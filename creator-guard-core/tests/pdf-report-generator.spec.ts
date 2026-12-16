import { describe, expect, it, vi } from 'vitest';
import { generateCreatorPDFReport } from '../services/pdf-report-generator';

function pdfTextHex(text: string): string {
  return Buffer.from(text, 'latin1').toString('hex').toUpperCase();
}

describe('generateCreatorPDFReport', () => {
  it('includes accumulated audited videos in a Vidoo PDF', async () => {
    const videos = Array.from({ length: 75 }, (_, index) => ({
      url: `https://www.youtube.com/watch?v=video-${index}`,
      title: `Video acumulado ${index + 1}`,
      legalRisk: false,
      error: null,
      links: [],
    }));
    const report = await generateCreatorPDFReport(
      'creator-1',
      [],
      [],
      [],
      videos,
    );

    expect(report).not.toBeNull();
    const pdf = report!.toString('latin1');
    expect(pdf).toContain(pdfTextHex('Vidoo'));
    expect(pdf).toContain(pdfTextHex('Videos auditados acumulados: 75'));
    expect(pdf).toContain(pdfTextHex('Video acumulado 75'));
  });
  it('creates a PDF with the summary and only the requested creator findings', async () => {
    const report = await generateCreatorPDFReport('creator-1', [
      {
        userId: 'creator-1',
        timestamp: '2026-11-01T10:00:00.000Z',
        brokenLinks: 1,
        links: [{ url: 'https://broken.example/creator', status: 'roto' }],
        legalRisk: true,
        triggerPriceAlert: true,
      },
      {
        userId: 'creator-2',
        timestamp: '2026-11-02T10:00:00.000Z',
        brokenLinks: 8,
        links: [{ url: 'https://private.example/other-user', status: 'roto' }],
        legalRisk: true,
        triggerPriceAlert: true,
      },
    ]);

    expect(report).toBeInstanceOf(Buffer);
    const pdf = report?.toString('latin1') ?? '';
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain(pdfTextHex('Vidoo - REPORTE EJECUTIVO DE AUDITORÍA'));
    expect(pdf).toContain(pdfTextHex('Total de enlaces rotos: 1'));
    expect(pdf).toContain(pdfTextHex('Total de infracciones legales: 1'));
    expect(pdf).toContain(pdfTextHex('Total de alertas de precio: 1'));
    expect(pdf).toContain(pdfTextHex('https://broken.example/creator'));
    expect(pdf).not.toContain(pdfTextHex('https://private.example/other-user'));
    expect(pdf.endsWith('%%EOF')).toBe(true);
  });

  it('returns null and logs when report generation receives invalid input', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      generateCreatorPDFReport('creator-1', null as unknown as any[]),
    ).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('includes exhausted products and same-user contract expiration findings in summary and details', async () => {
    const report = await generateCreatorPDFReport(
      'creator-1',
      [
        {
          userId: 'creator-1',
          timestamp: '2026-11-20T10:00:00.000Z',
          enlacesAgotados: 2,
          links: [
            { url: 'https://shop.example/out', status: 'agotado', isOutOfStock: true },
          ],
        },
      ],
      [
        {
          userId: 'creator-1',
          tipo: 'contract_expiration_critical',
          mensaje: 'La marca Acme sigue publicada.',
          createdAt: '2026-11-21T10:00:00.000Z',
        },
        {
          userId: 'creator-2',
          tipo: 'contract_expiration_critical',
          mensaje: 'No debe aparecer en el reporte.',
        },
      ],
      [
        {
          userId: 'creator-1',
          status: 'expired',
          alertSent: true,
          enlaceSigueActivo: true,
          brandName: 'Acme',
          videoUrl: 'https://youtube.com/watch?v=creator-video',
        },
        {
          userId: 'creator-2',
          status: 'expired',
          alertSent: true,
          enlaceSigueActivo: true,
          brandName: 'Other Brand',
          videoUrl: 'https://youtube.com/watch?v=private-video',
        },
      ],
    );

    const pdf = report?.toString('latin1') ?? '';
    expect(pdf).toContain(pdfTextHex('Total de productos agotados: 2'));
    expect(pdf).toContain(pdfTextHex('Total de alertas de contratos vencidos: 1'));
    expect(pdf).toContain(pdfTextHex('Contratos vencidos con enlace o mención activa: 1'));
    expect(pdf).toContain(pdfTextHex('Producto agotado: https://shop.example/out'));
    expect(pdf).toContain(pdfTextHex('Alerta de contrato vencido: La marca Acme sigue publicada.'));
    expect(pdf).toContain(pdfTextHex('Contrato vencido con enlace activo: Acme'));
    expect(pdf).not.toContain(pdfTextHex('No debe aparecer en el reporte.'));
    expect(pdf).not.toContain(pdfTextHex('private-video'));
  });
});
