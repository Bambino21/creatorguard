export interface AuditedLink {
  url: string;
  status: 'ok' | 'roto' | 'agotado';
  isOutOfStock: boolean;
}

const OUT_OF_STOCK_SIGNALS = [
  /\bout\s+of\s+stock\b/i,
  /\bcurrently\s+unavailable\b/i,
  /\bagotad[oa]s?\b/i,
  /\bsin\s+stock\b/i,
  /\bno\s+disponible\s+por\s+el\s+momento\b/i,
  /\bstock\s+indisponible\b/i,
];

function getVisiblePageText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function containsOutOfStockSignal(html: string): boolean {
  const availabilityMetadata =
    /(?:schema\.org\/OutOfStock|["'](?:availability|stockstatus)["']\s*[:=]\s*["'][^"']*(?:outofstock|out_of_stock|soldout|agotado|sin stock))/i;
  if (availabilityMetadata.test(html)) {
    return true;
  }

  const visibleText = getVisiblePageText(html);
  return OUT_OF_STOCK_SIGNALS.some((signal) => signal.test(visibleText));
}

function getLinkResult(url: string, isOutOfStock: boolean): AuditedLink {
  return {
    url,
    status: isOutOfStock ? 'agotado' : 'ok',
    isOutOfStock,
  };
}

export async function auditLink(url: string, fetcher: typeof fetch = fetch): Promise<AuditedLink> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return { url, status: 'roto', isOutOfStock: false };
  }

  if (response.status < 200 || response.status >= 400) {
    return { url, status: 'roto', isOutOfStock: false };
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType && !/html|xhtml|json|text\//i.test(contentType)) {
    return getLinkResult(url, false);
  }

  try {
    return getLinkResult(url, containsOutOfStockSignal(await response.text()));
  } catch {
    return getLinkResult(url, false);
  }
}
