import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPdfReportRouter } from '../pdf-report-routes';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

async function getReport(
  router: ReturnType<typeof createPdfReportRouter>,
  token?: string,
): Promise<Response> {
  const app = express();
  app.use('/api/reports/pdf', router);
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}/api/reports/pdf`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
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

describe('GET /api/reports/pdf', () => {
  it('returns a PDF containing only the authenticated creator report', async () => {
    const loadScans = vi.fn().mockResolvedValue([
      {
        userId: 'creator-1',
        brokenLinks: 1,
        links: [{ url: 'https://broken.example/', status: 'roto' }],
      },
      {
        userId: 'creator-2',
        brokenLinks: 10,
        links: [{ url: 'https://private.example/', status: 'roto' }],
      },
    ]);
    const router = createPdfReportRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      loadScans,
    );

    const response = await getReport(router, 'valid-token');
    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/pdf');
    expect(response.headers.get('content-disposition')).toContain('attachment;');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain(Buffer.from('https://broken.example/', 'latin1').toString('hex').toUpperCase());
    expect(pdf).not.toContain(
      Buffer.from('https://private.example/', 'latin1').toString('hex').toUpperCase(),
    );
    expect(loadScans).toHaveBeenCalledWith('creator-1');
  });

  it('rejects unauthenticated report requests', async () => {
    const loadScans = vi.fn();
    const response = await getReport(createPdfReportRouter(vi.fn(), loadScans));

    expect(response.status).toBe(401);
    expect(loadScans).not.toHaveBeenCalled();
  });
});
