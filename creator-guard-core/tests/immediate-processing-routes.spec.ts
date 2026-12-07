import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImmediateProcessingRouter } from '../immediate-processing-routes';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

async function postRequest(
  router: ReturnType<typeof createImmediateProcessingRouter>,
  path: string,
  body: Record<string, unknown>,
  token = 'valid-token',
): Promise<Response> {
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}/api/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe('immediate processing routes', () => {
  async function deleteRequest(
    router: ReturnType<typeof createImmediateProcessingRouter>,
    path: string,
  ): Promise<Response> {
    const app = express();
    app.use('/api', router);
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address() as AddressInfo;
    return fetch(`http://127.0.0.1:${address.port}/api/${path}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer valid-token' },
    });
  }

  it('deletes an owned price-watch request through DELETE /price-watchdog/:id', async () => {
    const remove = vi.fn().mockResolvedValue('deleted');
    const router = createImmediateProcessingRouter(
      async () => ({ uid: 'creator-1' }),
      async () => null,
      vi.fn(),
      vi.fn(),
      async (url) => new URL(url),
      remove,
    );
    const response = await deleteRequest(router, 'price-watchdog/price-1');
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalledWith('creator-1', 'price-1');
  });

  it('rejects deleting a request owned by another user', async () => {
    const router = createImmediateProcessingRouter(
      async () => ({ uid: 'creator-1' }),
      async () => null,
      vi.fn(),
      vi.fn(),
      async (url) => new URL(url),
      vi.fn().mockResolvedValue('forbidden'),
    );
    const response = await deleteRequest(router, 'price-watchdog/price-2');
    expect(response.status).toBe(403);
  });

  it('authenticates, binds the audit request to the user, and returns its processed state', async () => {
    const processAudit = vi.fn().mockResolvedValue({
      id: 'audit-1',
      status: 'PROCESADO',
    });
    const router = createImmediateProcessingRouter(
      async (token) => ({ uid: token === 'valid-token' ? 'creator-1' : '' }),
      async () => null,
      processAudit,
      vi.fn(),
      async (url) => new URL(url),
    );

    const response = await postRequest(
      router,
      'audit',
      { url: 'https://www.youtube.com/watch?v=abcdefghijk', platform: 'youtube' },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'audit-1', status: 'PROCESADO' });
    expect(processAudit).toHaveBeenCalledWith({
      userId: 'creator-1',
      url: 'https://www.youtube.com/watch?v=abcdefghijk',
      platform: 'youtube',
    });
  });

  it('rejects requests without a valid authenticated token', async () => {
    const router = createImmediateProcessingRouter(
      async () => {
        throw new Error('invalid token');
      },
      async () => null,
      vi.fn(),
      vi.fn(),
      async (url) => new URL(url),
    );

    const response = await postRequest(
      router,
      'audit',
      { url: 'https://youtu.be/abcdefghijk', platform: 'youtube' },
    );

    expect(response.status).toBe(401);
  });

  it('requires Premium before creating an immediate price-watch request', async () => {
    const processPrice = vi.fn();
    const router = createImmediateProcessingRouter(
      async () => ({ uid: 'creator-1' }),
      async () => ({ isPremium: false }),
      vi.fn(),
      processPrice,
      async (url) => new URL(url),
    );

    const response = await postRequest(router, 'price-watchdog', {
      url: 'https://www.amazon.com/dp/B000000000',
      expectedPrice: 199,
      store: 'Amazon',
    });

    expect(response.status).toBe(403);
    expect(processPrice).not.toHaveBeenCalled();
  });

  it('waits for the initial price scan and returns the saved result', async () => {
    const processPrice = vi.fn().mockResolvedValue({
      id: 'price-1',
      status: 'activo',
      precioReal: 199,
      resultadoSemaforo: 'match',
    });
    const router = createImmediateProcessingRouter(
      async () => ({ uid: 'creator-1' }),
      async () => ({ isPremium: true }),
      vi.fn(),
      processPrice,
      async (url) => new URL(url),
    );

    const response = await postRequest(router, 'price-watchdog', {
      url: 'https://www.amazon.com/dp/B000000000',
      expectedPrice: 199,
      store: 'Amazon',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: 'price-1',
      status: 'activo',
      precioReal: 199,
      resultadoSemaforo: 'match',
    });
    expect(processPrice).toHaveBeenCalledWith({
      userId: 'creator-1',
      url: 'https://www.amazon.com/dp/B000000000',
      expectedPrice: 199,
      store: 'Amazon',
    });
  });

  it('accepts an affiliate short link without changing the saved original URL', async () => {
    const processPrice = vi.fn().mockResolvedValue({ id: 'price-2', status: 'activo' });
    const router = createImmediateProcessingRouter(
      async () => ({ uid: 'creator-1' }),
      async () => ({ isPremium: true }),
      vi.fn(),
      processPrice,
      async (url) => new URL(url),
    );
    const response = await postRequest(router, 'price-watchdog', {
      url: 'https://short.example/affiliate',
      expectedPrice: 199,
      store: 'Amazon',
    });
    expect(response.status).toBe(200);
    expect(processPrice).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://short.example/affiliate',
      store: 'Amazon',
    }));
  });
});
