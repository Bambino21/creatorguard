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
    const loadReportData = vi.fn().mockResolvedValue({
      scans: [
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
      ],
      brandDealAlerts: [],
      contracts: [],
    });
    const router = createPdfReportRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      vi.fn().mockResolvedValue({ isPremium: true }),
      loadReportData,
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
    expect(loadReportData).toHaveBeenCalledWith('creator-1');
  });

  it('rejects unauthenticated report requests', async () => {
    const loadReportData = vi.fn();
    const response = await getReport(
      createPdfReportRouter(vi.fn(), vi.fn(), loadReportData),
    );

    expect(response.status).toBe(401);
    expect(loadReportData).not.toHaveBeenCalled();
  });

  it('loads contract alerts and contracts only for the authenticated creator', async () => {
    const loadReportData = vi.fn().mockResolvedValue({
      scans: [],
      brandDealAlerts: [
        {
          userId: 'creator-1',
          tipo: 'brand_deal',
          mensaje: 'Contrato Acme vencido.',
        },
      ],
      contracts: [
        {
          userId: 'creator-1',
          status: 'expired',
          alertSent: true,
          enlaceSigueActivo: true,
          brandName: 'Acme',
        },
      ],
    });
    const router = createPdfReportRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      vi.fn().mockResolvedValue({ isPremium: true }),
      loadReportData,
    );

    const response = await getReport(router, 'valid-token');
    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');

    expect(response.status).toBe(200);
    expect(pdf).toContain(
      Buffer.from('Total de alertas de contratos vencidos: 1', 'latin1').toString('hex').toUpperCase(),
    );
    expect(pdf).toContain(
      Buffer.from('Contratos vencidos con enlace o mención activa: 1', 'latin1')
        .toString('hex')
        .toUpperCase(),
    );
    expect(loadReportData).toHaveBeenCalledWith('creator-1');
  });

  it.each([null, { isPremium: false }, { isPremium: 'true' }])(
    'rejects PDF access when the authenticated user profile is not Premium (%s)',
    async (profile) => {
      const loadProfile = vi.fn().mockResolvedValue(profile);
      const loadReportData = vi.fn();
      const response = await getReport(
        createPdfReportRouter(
          vi.fn().mockResolvedValue({ uid: 'creator-1' }),
          loadProfile,
          loadReportData,
        ),
        'valid-token',
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: 'Se requiere una suscripción Premium activa.',
      });
      expect(loadProfile).toHaveBeenCalledWith('creator-1');
      expect(loadReportData).not.toHaveBeenCalled();
    },
  );
});
