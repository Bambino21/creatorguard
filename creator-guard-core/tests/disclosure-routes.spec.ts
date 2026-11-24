import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_DISCLOSURE_SUGGESTION, LEGAL_DISCLOSURE_WARNING } from '../disclosures';
import { createDisclosureRouter } from '../disclosure-routes';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

async function postAnalysis(
  router: ReturnType<typeof createDisclosureRouter>,
  options: { token?: string; body: Record<string, unknown> },
): Promise<Response> {
  const app = express();
  app.use(express.json());
  app.use('/api/disclosures', router);
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}/api/disclosures/analyze`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: JSON.stringify(options.body),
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

describe('POST /api/disclosures/analyze', () => {
  it('uses the crawler legal assessment for authenticated descriptions', async () => {
    const verifyIdToken = vi.fn().mockResolvedValue({ uid: 'creator-1' });
    const response = await postAnalysis(createDisclosureRouter(verifyIdToken), {
      token: 'valid-token',
      body: { description: 'Gracias a Acme por este producto.' },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      legalRisk: true,
      mensajeLegal: LEGAL_DISCLOSURE_WARNING,
      sugerenciaLegal: LEGAL_DISCLOSURE_SUGGESTION,
    });
    expect(verifyIdToken).toHaveBeenCalledWith('valid-token');
  });

  it('rejects unauthenticated requests and invalid descriptions', async () => {
    const router = createDisclosureRouter(vi.fn().mockResolvedValue({ uid: 'creator-1' }));
    const unauthenticated = await postAnalysis(router, { body: { description: 'Acme' } });
    expect(unauthenticated.status).toBe(401);

    const invalidDescription = await postAnalysis(router, {
      token: 'valid-token',
      body: { description: '   ' },
    });
    expect(invalidDescription.status).toBe(400);
  });
});
