import { describe, expect, it, vi } from 'vitest';
import { generateCreatorPDFReport } from '../services/pdf-report-generator';

function pdfTextHex(text: string): string {
  return Buffer.from(text, 'latin1').toString('hex').toUpperCase();
}

describe('generateCreatorPDFReport', () => {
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
    expect(pdf).toContain(pdfTextHex('CREATORGUARD - REPORTE EJECUTIVO DE AUDITORÍA'));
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
});
