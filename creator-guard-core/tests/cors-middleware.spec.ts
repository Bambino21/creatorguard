import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VidooCors } from '../cors-middleware';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

async function request(
  method: 'GET' | 'OPTIONS',
  origin?: string,
): Promise<Response> {
  const app = express();
  app.use(VidooCors);
  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}/health`, {
    method,
    headers: origin ? { Origin: origin } : undefined,
  });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe('Vidoo CORS middleware', () => {
  it.each([
    'https://creatorguard-2f508.web.app',
    'https://creatorguard-2f508.firebaseapp.com',
    'https://vidoo-mx.web.app',
    'http://localhost:4201',
  ])('allows the configured frontend origin %s', async (origin) => {
    const response = await request('GET', origin);

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  });

  it('allows origins supplied by CORS_ORIGIN', async () => {
    vi.stubEnv('CORS_ORIGIN', 'https://render-preview.example, https://custom.example');
    const response = await request('GET', 'https://custom.example');

    expect(response.headers.get('access-control-allow-origin')).toBe('https://custom.example');
  });

  it('handles allowed preflight requests with Stripe webhook headers', async () => {
    const response = await request('OPTIONS', 'https://vidoo-mx.web.app');

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-headers')).toContain('Stripe-Signature');
  });

  it('does not grant CORS access to unknown origins', async () => {
    const response = await request('GET', 'https://unknown.example');

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects preflight requests from unknown origins', async () => {
    const response = await request('OPTIONS', 'https://unknown.example');

    expect(response.status).toBe(403);
  });
});
