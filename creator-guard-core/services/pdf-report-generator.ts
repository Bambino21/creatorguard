import { Buffer } from 'node:buffer';

type ReportRecord = Record<string, unknown>;

interface ReportLine {
  text: string;
  size?: number;
  bold?: boolean;
  color?: string;
}

interface Finding {
  date: Date;
  type: string;
  description: string;
}

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 48;
const MAX_DESCRIPTION_LENGTH = 500;

function asRecord(value: unknown): ReportRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ReportRecord)
    : null;
}

function asNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function getScanDate(scan: ReportRecord): Date {
  const value =
    scan['timestamp'] ??
    scan['createdAt'] ??
    scan['fechaActualizacion'] ??
    scan['endDate'] ??
    scan['expirationDate'];
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof value.toDate === 'function'
  ) {
    const date = value.toDate();
    if (date instanceof Date && Number.isFinite(date.getTime())) {
      return date;
    }
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) {
      return date;
    }
  }
  return new Date(0);
}

function getDescription(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > MAX_DESCRIPTION_LENGTH
    ? `${normalized.slice(0, MAX_DESCRIPTION_LENGTH)}...`
    : normalized;
}

function getFindings(scans: ReportRecord[]): {
  brokenLinks: number;
  outOfStockProducts: number;
  legalInfractions: number;
  priceAlerts: number;
  findings: Finding[];
} {
  let brokenLinks = 0;
  let outOfStockProducts = 0;
  let legalInfractions = 0;
  let priceAlerts = 0;
  const findings: Finding[] = [];

  for (const scan of scans) {
    const date = getScanDate(scan);
    const links = Array.isArray(scan['links'])
      ? scan['links'].map(asRecord).filter((link): link is ReportRecord => link !== null)
      : [];
    const broken = links.filter(
      (link) => link['status'] === 'roto' || link['status'] === 404 || link['statusCode'] === 404,
    );
    const explicitBrokenCount = asNonNegativeNumber(scan['brokenLinks']);
    const brokenCount = Math.max(explicitBrokenCount ?? 0, broken.length);
    brokenLinks += brokenCount;
    if (brokenCount > 0) {
      if (broken.length > 0) {
        for (const link of broken) {
          findings.push({
            date,
            type: 'Enlace roto',
            description: getDescription(link['url']) || 'Se detectó un enlace roto.',
          });
        }
        if (brokenCount > broken.length) {
          findings.push({
            date,
            type: 'Enlaces rotos',
            description: `Se detectaron ${brokenCount - broken.length} enlaces rotos adicionales.`,
          });
        }
      } else {
        findings.push({
          date,
          type: 'Enlaces rotos',
          description: `Se detectaron ${brokenCount} enlaces rotos.`,
        });
      }
    }

    const outOfStock = links.filter(
      (link) => link['status'] === 'agotado' || link['isOutOfStock'] === true,
    );
    const explicitOutOfStockCount = asNonNegativeNumber(scan['enlacesAgotados']);
    const outOfStockCount = Math.max(explicitOutOfStockCount ?? 0, outOfStock.length);
    outOfStockProducts += outOfStockCount;
    for (const link of outOfStock) {
      findings.push({
        date,
        type: 'Producto agotado',
        description: getDescription(link['url']) || 'Se detectó un producto agotado.',
      });
    }
    if (outOfStockCount > outOfStock.length) {
      findings.push({
        date,
        type: 'Productos agotados',
        description: `Se detectaron ${outOfStockCount - outOfStock.length} productos agotados adicionales.`,
      });
    }

    const hasLegalInfraction =
      scan['legalRisk'] === true ||
      scan['resultadoLegal'] === 'RIESGO' ||
      scan['legalInfraction'] === true;
    if (hasLegalInfraction) {
      legalInfractions += 1;
      findings.push({
        date,
        type: 'Infracción legal',
        description:
          getDescription(scan['warningMessage']) ||
          'Se detectó una posible falta de divulgación publicitaria.',
      });
    }

    const priceChecks = Array.isArray(scan['eCommercePriceChecks'])
      ? scan['eCommercePriceChecks']
          .map(asRecord)
          .filter((check): check is ReportRecord => check !== null)
      : [];
    const triggeredChecks = priceChecks.filter((check) => check['triggerPriceAlert'] === true);
    const hasPriceAlert = scan['triggerPriceAlert'] === true || triggeredChecks.length > 0;
    if (hasPriceAlert) {
      priceAlerts += triggeredChecks.length > 0 ? triggeredChecks.length : 1;
      if (triggeredChecks.length > 0) {
        for (const check of triggeredChecks) {
          findings.push({
            date,
            type: 'Alerta de precio',
            description: getDescription(
              `${String(check['store'] ?? 'Tienda')}: ${String(check['url'] ?? '')} ` +
                `(esperado: ${String(check['expectedPrice'] ?? 'N/D')}, detectado: ${String(check['detectedPrice'] ?? 'N/D')} ${String(check['currency'] ?? 'MXN')})`,
            ),
          });
        }
      } else {
        findings.push({
          date,
          type: 'Alerta de precio',
          description: getDescription(scan['warningMessage']) || 'El precio monitoreado cambió.',
        });
      }
    }
  }

  findings.sort(
    (left, right) =>
      right.date.getTime() - left.date.getTime() || left.type.localeCompare(right.type, 'es'),
  );
  return { brokenLinks, outOfStockProducts, legalInfractions, priceAlerts, findings };
}

function isBrandDealAlert(alert: ReportRecord): boolean {
  const type = typeof alert['tipo'] === 'string' ? alert['tipo'].toLowerCase() : '';
  return type === 'brand_deal' || type === 'brand_deal_tracker' || type.startsWith('contract_expiration');
}

function wrapText(text: string, maxLength: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && `${line} ${word}`.length > maxLength) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines.length > 0 ? lines : [''];
}

function toPdfTextHex(text: string): string {
  const bytes = Array.from(text, (character) => {
    const code = character.codePointAt(0) ?? 63;
    return code <= 255 ? code : 63;
  });
  return bytes
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function escapePdfText(text: string): string {
  return toPdfTextHex(text);
}

function createPageContent(lines: ReportLine[], pageNumber: number, totalPages: number): string {
  const commands: string[] = [];
  let y = PAGE_HEIGHT - MARGIN;
  for (const line of lines) {
    const size = line.size ?? 10;
    const leading = size + 5;
    if (line.color) {
      commands.push(`${line.color} rg`);
    } else {
      commands.push('0.12 0.16 0.22 rg');
    }
    commands.push(
      `BT /${line.bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${MARGIN} ${y} Tm <${escapePdfText(line.text)}> Tj ET`,
    );
    y -= leading;
  }
  commands.push('0.45 0.49 0.55 rg');
  commands.push(
    `BT /F1 8 Tf 1 0 0 1 ${PAGE_WIDTH - MARGIN - 70} 26 Tm <${escapePdfText(`Página ${pageNumber} de ${totalPages}`)}> Tj ET`,
  );
  return commands.join('\n');
}

function buildPdf(lines: ReportLine[]): Buffer {
  const pageLines: ReportLine[][] = [];
  let page: ReportLine[] = [];
  let usedHeight = 0;
  for (const line of lines) {
    const height = (line.size ?? 10) + 5;
    if (usedHeight + height > PAGE_HEIGHT - MARGIN * 2) {
      pageLines.push(page);
      page = [];
      usedHeight = 0;
    }
    page.push(line);
    usedHeight += height;
  }
  if (page.length > 0 || pageLines.length === 0) {
    pageLines.push(page);
  }

  const objects = new Map<number, Buffer>();
  const pageReferences: number[] = [];
  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'ascii'));
  objects.set(
    3,
    Buffer.from(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      'ascii',
    ),
  );
  objects.set(
    4,
    Buffer.from(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      'ascii',
    ),
  );

  pageLines.forEach((linesOnPage, index) => {
    const pageId = 5 + index * 2;
    const streamId = pageId + 1;
    const content = Buffer.from(
      createPageContent(linesOnPage, index + 1, pageLines.length),
      'ascii',
    );
    pageReferences.push(pageId);
    objects.set(
      pageId,
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamId} 0 R >>`,
        'ascii',
      ),
    );
    objects.set(
      streamId,
      Buffer.concat([
        Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'ascii'),
        content,
        Buffer.from('\nendstream', 'ascii'),
      ]),
    );
  });

  objects.set(
    2,
    Buffer.from(
      `<< /Type /Pages /Kids [${pageReferences.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageReferences.length} >>`,
      'ascii',
    ),
  );

  const maxObjectId = Math.max(...objects.keys());
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets = Array<number>(maxObjectId + 1).fill(0);
  let offset = chunks[0].length;
  for (let id = 1; id <= maxObjectId; id += 1) {
    const object = objects.get(id);
    if (!object) {
      continue;
    }
    offsets[id] = offset;
    const objectChunk = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, 'ascii'),
      object,
      Buffer.from('\nendobj\n', 'ascii'),
    ]);
    chunks.push(objectChunk);
    offset += objectChunk.length;
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${maxObjectId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxObjectId; id += 1) {
    xref += offsets[id]
      ? `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
      : '0000000000 00000 f \n';
  }
  xref += `trailer\n<< /Size ${maxObjectId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  chunks.push(Buffer.from(xref, 'ascii'));
  return Buffer.concat(chunks);
}

export function generateContractProof(input: {
  brandName: string;
  startDate: Date;
  endDate: Date;
  videoUrl: string;
  status: string;
  lastReview: Date | null;
}): Buffer {
  const date = (value: Date) => new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City', year: 'numeric', month: 'long', day: 'numeric',
  }).format(value);
  const lines: ReportLine[] = [
    { text: 'Vidoo - Comprobante de seguimiento', size: 18, bold: true },
    { text: `Marca: ${input.brandName}`, bold: true },
    { text: `Inicio: ${date(input.startDate)}` },
    { text: `Vencimiento: ${date(input.endDate)}` },
    { text: 'Video:' },
    ...wrapText(input.videoUrl, 75).map((text) => ({ text })),
    ...wrapText(`Estado registrado: ${input.status}`, 75).map((text) => ({ text })),
    { text: input.lastReview
      ? `Última solicitud o revisión registrada: ${date(input.lastReview)}`
      : 'Sin solicitud o revisión automática registrada.' },
    ...wrapText('Este documento refleja el estado registrado y no garantiza que el enlace haya permanecido publicado durante todo el acuerdo.', 75)
      .map((text) => ({ text })),
  ];
  return buildPdf(lines);
}

export async function generateCreatorPDFReport(
  userId: string,
  scansHistory: any[],
  brandDealAlerts: Record<string, unknown>[] = [],
  contracts: Record<string, unknown>[] = [],
  auditedVideos: Record<string, unknown>[] = [],
): Promise<Buffer | null> {
  try {
    if (!userId.trim()) {
      throw new Error('Se requiere un userId para generar el reporte.');
    }
    if (!Array.isArray(scansHistory)) {
      throw new Error('scansHistory debe ser un arreglo.');
    }

    const scans = scansHistory
      .map(asRecord)
      .filter((scan): scan is ReportRecord => scan !== null && scan['userId'] === userId);
    const totals = getFindings(scans);
    const userBrandDealAlerts = brandDealAlerts.filter(
      (alert) => alert['userId'] === userId && isBrandDealAlert(alert),
    );
    const userExpiredContracts = contracts.filter(
      (contract) =>
        contract['userId'] === userId &&
        contract['status'] === 'expired' &&
        contract['alertSent'] === true,
    );
    const activeExpiredContracts = userExpiredContracts.filter(
      (contract) => contract['enlaceSigueActivo'] === true,
    );
    const lines: ReportLine[] = [
      { text: 'Vidoo - REPORTE EJECUTIVO DE AUDITORÍA', size: 16, bold: true },
      { text: `Generado: ${new Date().toLocaleString('es-MX')}`, size: 9, color: '0.35 0.39 0.45' },
      { text: `Creador: ${userId}`, size: 9, color: '0.35 0.39 0.45' },
      { text: '', size: 5 },
      { text: 'RESUMEN', size: 13, bold: true, color: '0.12 0.32 0.55' },
      { text: `Total de enlaces rotos: ${totals.brokenLinks}`, bold: true },
      { text: `Total de productos agotados: ${totals.outOfStockProducts}`, bold: true },
      { text: `Total de infracciones legales: ${totals.legalInfractions}`, bold: true },
      { text: `Total de alertas de precio: ${totals.priceAlerts}`, bold: true },
      { text: `Total de alertas de contratos vencidos: ${userBrandDealAlerts.length}`, bold: true },
      {
        text: `Contratos vencidos con enlace o mención activa: ${activeExpiredContracts.length}`,
        bold: true,
      },
      { text: `Videos auditados acumulados: ${auditedVideos.length}`, bold: true },
      { text: `Escaneos incluidos: ${scans.length}`, size: 9 },
      { text: '', size: 5 },
      { text: 'VIDEOS AUDITADOS ACUMULADOS', size: 13, bold: true, color: '0.12 0.32 0.55' },
      ...(auditedVideos.length === 0
        ? [{ text: 'Aún no hay videos acumulados en esta revisión.', size: 9 } as ReportLine]
        : auditedVideos.flatMap((video, index) => {
            const url = typeof video['url'] === 'string' ? video['url'] : '';
            const title = typeof video['title'] === 'string' ? video['title'] : '';
            const label = `${index + 1}. ${title || 'Video auditado'}`;
            return [
              { text: label, size: 9, bold: true } as ReportLine,
              ...wrapText(url, 88).map((text) => ({ text, size: 8 } as ReportLine)),
            ];
          })),
      { text: '', size: 5 },
      {
        text: 'HALLAZGOS DETALLADOS (más recientes primero)',
        size: 13,
        bold: true,
        color: '0.12 0.32 0.55',
      },
    ];

    const brandDealFindings: Finding[] = [
      ...userBrandDealAlerts.map((alert) => ({
        date: getScanDate(alert),
        type: 'Alerta de contrato vencido',
        description:
          getDescription(alert['mensaje']) ||
          getDescription(alert['title']) ||
          'Se registró una alerta de contrato vencido.',
      })),
      ...userExpiredContracts.map((contract) => ({
        date: getScanDate(contract),
        type:
          contract['enlaceSigueActivo'] === true
            ? 'Contrato vencido con enlace activo'
            : 'Contrato vencido',
        description: getDescription(
          `${String(contract['brandName'] ?? 'Marca')} — ` +
            `${String(contract['videoUrl'] ?? contract['linkOrNote'] ?? 'sin URL asociada')}`,
        ),
      })),
    ];
    const allFindings = [...totals.findings, ...brandDealFindings].sort(
      (left, right) =>
        right.date.getTime() - left.date.getTime() || left.type.localeCompare(right.type, 'es'),
    );

    if (allFindings.length === 0) {
      lines.push({ text: 'No se encontraron hallazgos para este creador.', size: 10 });
    } else {
      for (const finding of allFindings) {
        const date =
          finding.date.getTime() === 0
            ? 'Fecha no disponible'
            : finding.date.toLocaleString('es-MX');
        const description = `${date} | ${finding.type}: ${finding.description}`;
        for (const wrappedLine of wrapText(description, 88)) {
          lines.push({ text: wrappedLine, size: 9 });
        }
        lines.push({ text: '', size: 3 });
      }
    }

    return buildPdf(lines);
  } catch (error: unknown) {
    console.error('No se pudo generar el reporte PDF de Vidoo:', error);
    return null;
  }
}
