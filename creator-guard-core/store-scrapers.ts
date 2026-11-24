export type StoreName =
  | 'amazon'
  | 'mercado_libre'
  | 'walmart'
  | 'liverpool'
  | 'aliexpress'
  | 'unknown';

export interface ProductPageData {
  price: number | null;
  currency: string | null;
  availability: 'in_stock' | 'out_of_stock' | null;
}

function isAmazonDomain(hostname: string): boolean {
  return /(^|\.)amazon\.(?:com|com\.mx|com\.br|com\.au|co\.uk|co\.jp|ca|de|es|fr|it|in|nl|se|pl|sg|ae|sa)$/i.test(
    hostname,
  );
}

export function getECommerceStore(url: string): StoreName {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (isAmazonDomain(hostname)) return 'amazon';
    if (/(^|\.)mercadolibre\.com(?:\.[a-z]{2})?$/.test(hostname)) return 'mercado_libre';
    if (/(^|\.)walmart\.(?:com|com\.mx|ca)$/.test(hostname)) return 'walmart';
    if (/(^|\.)liverpool\.com\.mx$/.test(hostname)) return 'liverpool';
    if (/(^|\.)aliexpress\.com$/.test(hostname)) return 'aliexpress';
  } catch {
    return 'unknown';
  }
  return 'unknown';
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function parsePrice(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;

  let normalized = value.replace(/[^\d,.-]/g, '');
  if (!normalized) return null;
  if (normalized.includes(',') && normalized.includes('.')) {
    normalized =
      normalized.lastIndexOf(',') > normalized.lastIndexOf('.')
        ? normalized.replace(/\./g, '').replace(',', '.')
        : normalized.replace(/,/g, '');
  } else if (normalized.includes(',')) {
    normalized = /,\d{1,2}$/.test(normalized)
      ? normalized.replace(',', '.')
      : normalized.replace(/,/g, '');
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function readAvailability(value: unknown): ProductPageData['availability'] {
  if (typeof value !== 'string') return null;
  if (/outofstock|soldout|discontinued|agotad|sin\s+stock|unavailable/i.test(value)) {
    return 'out_of_stock';
  }
  if (/instock|limitedavailability|onlineonly|in\s+stock|disponible/i.test(value)) {
    return 'in_stock';
  }
  return null;
}

function walkJsonLd(value: unknown, candidates: ProductPageData[]): void {
  if (Array.isArray(value)) {
    value.forEach((item) => walkJsonLd(item, candidates));
    return;
  }
  if (value === null || typeof value !== 'object') return;

  const record = value as Record<string, unknown>;
  const typeValue = record['@type'];
  const isProduct =
    typeValue === 'Product' ||
    (Array.isArray(typeValue) && typeValue.includes('Product'));
  if (isProduct || record['offers'] !== undefined) {
    const offers = Array.isArray(record['offers'])
      ? record['offers']
      : [record['offers'] ?? record];
    for (const offer of offers) {
      if (offer === null || typeof offer !== 'object') continue;
      const offerRecord = offer as Record<string, unknown>;
      const priceValue =
        offerRecord['price'] ??
        (offerRecord['priceSpecification'] as Record<string, unknown> | undefined)?.['price'];
      candidates.push({
        price: parsePrice(priceValue),
        currency:
          typeof offerRecord['priceCurrency'] === 'string'
            ? offerRecord['priceCurrency']
            : null,
        availability: readAvailability(offerRecord['availability']),
      });
    }
  }
  for (const child of Object.values(record)) {
    walkJsonLd(child, candidates);
  }
}

function getMetaAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(
    /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
  )) {
    attributes.set(
      (match[1] ?? '').toLowerCase(),
      decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? ''),
    );
  }
  return attributes;
}

function getMetaProductData(html: string): ProductPageData {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  let price: number | null = null;
  let currency: string | null = null;
  let availability: ProductPageData['availability'] = null;
  for (const tag of tags) {
    const attributes = getMetaAttributes(tag);
    const key = (
      attributes.get('property') ??
      attributes.get('name') ??
      attributes.get('itemprop') ??
      ''
    ).toLowerCase();
    const content = attributes.get('content') ?? '';
    if (
      price === null &&
      /^(?:product:price:amount|og:price:amount|price|price:amount)$/.test(key)
    ) {
      price = parsePrice(content);
    }
    if (
      !currency &&
      /^(?:product:price:currency|og:price:currency|pricecurrency)$/.test(key)
    ) {
      currency = content || null;
    }
    if (
      availability === null &&
      /^(?:product:availability|og:availability|availability|itemavailability)$/.test(key)
    ) {
      availability = readAvailability(content);
    }
  }
  return { price, currency, availability };
}

function readVisibleStockSignal(html: string): ProductPageData['availability'] {
  const visibleText = decodeHtmlEntities(
    html
      .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  );
  if (/out\s+of\s+stock|currently unavailable|agotad[oa]s?|sin stock|stock indisponible|no disponible/i.test(visibleText)) {
    return 'out_of_stock';
  }
  if (/in stock|disponible para (?:envío|entrega)|existencia disponible/i.test(visibleText)) {
    return 'in_stock';
  }
  return null;
}

export function extractProductPageData(html: string): ProductPageData {
  const jsonLdProducts: ProductPageData[] = [];
  const scripts =
    html.match(/<script\b(?=[^>]*type=["']application\/ld\+json["'])[^>]*>[\s\S]*?<\/script>/gi) ??
    [];
  for (const script of scripts) {
    const json = script.replace(/^<script\b[^>]*>|<\/script>$/gi, '').trim();
    try {
      walkJsonLd(JSON.parse(json) as unknown, jsonLdProducts);
    } catch {
      continue;
    }
  }

  const structuredProduct =
    jsonLdProducts.find((candidate) => candidate.price !== null) ?? jsonLdProducts[0];
  const meta = getMetaProductData(html);
  return {
    price: structuredProduct?.price ?? meta.price,
    currency: structuredProduct?.currency ?? meta.currency,
    availability:
      structuredProduct?.availability ??
      meta.availability ??
      readVisibleStockSignal(html),
  };
}
