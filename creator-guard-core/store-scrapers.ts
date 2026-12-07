import { fetchWithValidatedRedirects, RedirectFetchError, validatePublicHttpUrl } from './url-validation';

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
    if (isAmazonDomain(hostname) || hostname === 'amzn.to' || hostname === 'a.co') return 'amazon';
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

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

export const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_USER_AGENT,
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'es-MX,es;q=0.9',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

export const MOBILE_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-MX,es;q=0.9',
};

export const AMAZON_PRICE_SELECTORS = [
  '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen',
  '#corePrice_feature_div .a-price .a-offscreen',
  '.apexPriceToPay .a-offscreen',
  '#priceblock_ourprice',
  '#priceblock_dealprice',
  '#price_inside_buybox',
  '.a-price .a-offscreen',
  'meta[property="product:price:amount"]',
];

export function isAmazonBlockedHtml(html: string): boolean {
  return /Type the characters you see below|Escribe los caracteres que ves|api-services-support@amazon|To discuss automated access to Amazon data|\/errors\/validateCaptcha|automated access/i.test(
    html,
  );
}

function firstAmazonOffscreenPrice(fragment: string): number | null {
  for (const match of fragment.matchAll(
    /<span\b[^>]*class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*([^<]*?)\s*<\/span>/gi,
  )) {
    const price = parsePrice(decodeHtmlEntities(match[1] ?? ''));
    if (price !== null && price > 0) return price;
  }
  return null;
}

export function extractAmazonPrice(html: string): ProductPageData {
  const fallback = extractProductPageData(html);
  let price: number | null = null;

  for (const id of [
    'corePriceDisplay_desktop_feature_div',
    'corePrice_feature_div',
    'apex_desktop',
  ]) {
    const start = html.search(new RegExp(`id=["']${id}["']`, 'i'));
    if (start >= 0) {
      price = firstAmazonOffscreenPrice(html.slice(start, start + 6000));
      if (price !== null) break;
    }
  }

  if (price === null) {
    const legacy = html.match(
      /id=["'](?:priceblock_ourprice|priceblock_dealprice|price_inside_buybox)["'][^>]*>\s*([^<]+?)\s*</i,
    );
    price = parsePrice(decodeHtmlEntities(legacy?.[1] ?? ''));
  }

  if (price === null) price = firstAmazonOffscreenPrice(html);

  if (price === null) {
    const decoded = decodeHtmlEntities(html).replace(/\\"/g, '"');
    const buyboxIndex = decoded.indexOf('desktop_buybox_group_1');
    const buybox = buyboxIndex >= 0 ? decoded.slice(buyboxIndex, buyboxIndex + 12000) : '';
    const embedded =
      buybox.match(/"priceAmount"\s*:\s*(?:"([^"]+)"|(\d+(?:\.\d+)?))/i) ??
      buybox.match(/"displayPrice"\s*:\s*"([^"]+)"/i) ??
      decoded.match(/"priceAmount"\s*:\s*(?:"([^"]+)"|(\d+(?:\.\d+)?))/i);
    price = parsePrice(embedded?.[1] ?? embedded?.[2] ?? null);
  }

  const currency =
    html.match(/"currencyCode"\s*:\s*"([A-Z]{3})"/)?.[1] ?? fallback.currency;
  const availability =
    fallback.availability ??
    (/id=["']outOfStock["']/i.test(html) ? 'out_of_stock' : null);

  return {
    price: price ?? fallback.price,
    currency,
    availability,
  };
}

export async function fetchWithOptionalProxy(
  targetUrl: string,
  headers: Record<string, string> = BROWSER_HEADERS,
  fetchImpl: typeof fetch = fetch,
  validateUrl: (url: string) => Promise<URL> = validatePublicHttpUrl,
): Promise<Response> {
  const apiKey = process.env['SCRAPER_API_KEY']?.trim();
  if (!apiKey) {
    const { response } = await fetchWithValidatedRedirects(targetUrl, {
      headers,
      signal: AbortSignal.timeout(15_000),
    }, fetchImpl, validateUrl);
    return response;
  }

  const proxyUrl = `https://api.scraperapi.com/?api_key=${encodeURIComponent(apiKey)}&url=${encodeURIComponent(targetUrl)}&country_code=mx`;
  return fetchImpl(proxyUrl, { signal: AbortSignal.timeout(60_000) });
}

export async function fetchProductHtmlViaProxy(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProductPageData | null> {
  if (!process.env['SCRAPER_API_KEY']?.trim()) return null;
  try {
    const response = await fetchWithOptionalProxy(url, BROWSER_HEADERS, fetchImpl);
    if (!response.ok) return null;
    const data = extractProductPageData(await response.text());
    return data.price === null ? null : data;
  } catch {
    return null;
  }
}

export async function fetchAmazonProductData(
  url: string,
  fetchImpl: typeof fetch = fetch,
  validateUrl: (url: string) => Promise<URL> = validatePublicHttpUrl,
): Promise<{ data: ProductPageData; blocked: boolean }> {
  const response = await fetchWithOptionalProxy(url, BROWSER_HEADERS, fetchImpl, validateUrl);
  const usedProxy = Boolean(process.env['SCRAPER_API_KEY']?.trim());
  if (!usedProxy && response.url && getECommerceStore(response.url) !== 'amazon') {
    throw new Error('La respuesta redirigió fuera de Amazon.');
  }
  const html = await response.text();
  const data = extractAmazonPrice(html);
  const blocked = !response.ok || (data.price === null && isAmazonBlockedHtml(html));
  return { data, blocked };
}

export interface MercadoLibreId {
  id: string;
  kind: 'product' | 'item';
}

export interface MercadoLibreApiData extends ProductPageData {
  permalink: string | null;
}

export function extractMercadoLibreId(url: string): MercadoLibreId | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (getECommerceStore(url) !== 'mercado_libre') return null;

  const path = decodeURIComponent(parsed.pathname);
  const catalog = path.match(/\/p\/(M[A-Z]{2})-?(\d+)/i);
  if (catalog) {
    return { id: `${catalog[1].toUpperCase()}${catalog[2]}`, kind: 'product' };
  }
  const item = path.match(/(?:^|[/_-])(M[A-Z]{2})-?(\d{6,})/i);
  if (item) {
    return { id: `${item[1].toUpperCase()}${item[2]}`, kind: 'item' };
  }
  const wid = parsed.searchParams.get('wid')?.match(/^(M[A-Z]{2})-?(\d+)$/i);
  if (wid) {
    return { id: `${wid[1].toUpperCase()}${wid[2]}`, kind: 'item' };
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseMercadoLibreApiResponse(
  kind: MercadoLibreId['kind'],
  json: unknown,
): MercadoLibreApiData {
  const empty: MercadoLibreApiData = {
    price: null,
    currency: null,
    availability: null,
    permalink: null,
  };
  const body = asRecord(json);
  if (!body) return empty;

  if (kind === 'product') {
    const winner = asRecord(body['buy_box_winner']);
    const price = parsePrice(winner?.['price'] ?? body['price']);
    const permalink =
      typeof winner?.['permalink'] === 'string'
        ? winner['permalink']
        : typeof body['permalink'] === 'string'
          ? body['permalink']
          : null;
    return {
      price,
      currency:
        typeof winner?.['currency_id'] === 'string' ? winner['currency_id'] : null,
      availability: price === null ? null : winner ? 'in_stock' : 'out_of_stock',
      permalink,
    };
  }

  const price = parsePrice(body['price']);
  const quantity = body['available_quantity'];
  const status = typeof body['status'] === 'string' ? body['status'] : '';
  const unavailable =
    (typeof quantity === 'number' && quantity <= 0) ||
    (status !== '' && status !== 'active');
  return {
    price,
    currency: typeof body['currency_id'] === 'string' ? body['currency_id'] : null,
    availability: price === null ? null : unavailable ? 'out_of_stock' : 'in_stock',
    permalink: typeof body['permalink'] === 'string' ? body['permalink'] : null,
  };
}

// Devuelve null si la URL no tiene ID o la API no entrega precio (para usar el fallback HTML).
export async function fetchMercadoLibreProductData(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MercadoLibreApiData | null> {
  const ref = extractMercadoLibreId(url);
  if (!ref) return null;
  const endpoint = `https://api.mercadolibre.com/${ref.kind === 'product' ? 'products' : 'items'}/${ref.id}`;
  try {
    const response = await fetchImpl(endpoint, {
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const data = parseMercadoLibreApiResponse(ref.kind, await response.json());
    return data.price === null ? null : data;
  } catch {
    return null;
  }
}

export function cleanMercadoLibreUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (getECommerceStore(url) !== 'mercado_libre') return url;
    const ref = extractMercadoLibreId(url);
    const pathRef = extractMercadoLibreId(`${parsed.origin}${parsed.pathname}`);
    parsed.hash = '';
    parsed.search = '';
    if (ref && !pathRef) parsed.searchParams.set('wid', ref.id);
    return parsed.toString();
  } catch {
    return url;
  }
}

export function canonicalizeStoreUrl(input: string): string {
  const parsed = new URL(input);
  if (isAmazonDomain(parsed.hostname)) {
    const asin = parsed.pathname.match(/\/(?:dp|gp\/product)\/([a-z0-9]{10})(?:\/|$)/i);
    if (asin) return `${parsed.origin}/dp/${asin[1].toUpperCase()}`;
  }
  return getECommerceStore(input) === 'mercado_libre' ? cleanMercadoLibreUrl(input) : input;
}

export function extractMobileTextPrice(text: string, url: string): ProductPageData | null {
  const visible = decodeHtmlEntities(
    text
      .replace(/<(script|style|noscript|template|s|del)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<\/(?:p|div|section|h[1-6]|li|br)\s*>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' '),
  );
  const currencyPattern = /(?:MXN|USD|US\$|MX\$|\$)\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d.,])/gi;
  for (const rawLine of visible.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (
      !/\b(?:precio(?:\s+(?:actual|de venta|final))?|price|ahora)\b/i.test(line) ||
      /mensual|meses|cuotas?|installments?|por mes|antes|anterior|tachado|env[ií]o|ahorr|descuento|relacionad|recomendad|sugerid/i.test(line)
    ) continue;
    const matches = [...line.matchAll(currencyPattern)];
    if (matches.length !== 1) continue;
    const match = matches[0];
    if (/[-−]$/.test(line.slice(0, match?.index ?? 0).trimEnd())) continue;
    const price = parsePrice(match?.[1]);
    if (price === null || price <= 0) continue;
    const marker = match?.[0].toUpperCase() ?? '';
    const hostname = new URL(url).hostname.toLowerCase();
    const currency = /USD|US\$/.test(marker)
      ? 'USD'
      : /MXN|MX\$/.test(marker) || hostname.endsWith('.com.mx')
        ? 'MXN'
        : hostname.endsWith('amazon.com') ? 'USD' : null;
    return { price, currency, availability: readVisibleStockSignal(text) };
  }
  return null;
}

export async function fetchMobileProductData(
  input: string,
  fetcher: typeof fetch = fetch,
  validateUrl: (url: string) => Promise<URL> = validatePublicHttpUrl,
): Promise<ProductPageData | null> {
  const url = canonicalizeStoreUrl(input);
  const store = getECommerceStore(url);
  if (store !== 'amazon' && store !== 'mercado_libre') return null;
  const validateStoreUrl = async (target: string): Promise<URL> => {
    const validated = await validateUrl(target);
    if (getECommerceStore(validated.toString()) !== store) {
      throw new Error('El respaldo móvil redirigió fuera de la tienda original.');
    }
    return validated;
  };
  const { response, url: finalUrl } = await fetchWithValidatedRedirects(
    url,
    { headers: MOBILE_BROWSER_HEADERS, signal: AbortSignal.timeout(15_000) },
    fetcher,
    validateStoreUrl,
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`El respaldo móvil respondió HTTP ${response.status}.`);
  }
  const html = await response.text();
  if (isAmazonBlockedHtml(html) || /captcha|verifica que eres humano|verify you are human/i.test(html)) {
    throw new Error('La tienda devolvió una página de bloqueo.');
  }
  const structured = store === 'amazon' ? extractAmazonPrice(html) : extractProductPageData(html);
  if (structured.price !== null && Number.isFinite(structured.price) && structured.price > 0) {
    return structured;
  }
  return extractMobileTextPrice(html, finalUrl.toString());
}

export async function withMobilePriceFallback(
  url: string,
  primary: () => Promise<ProductPageData>,
  mobile: (url: string) => Promise<ProductPageData | null> = fetchMobileProductData,
): Promise<ProductPageData> {
  let result: ProductPageData = { price: null, currency: null, availability: null };
  try {
    result = await primary();
  } catch (error: unknown) {
    console.warn('La lectura principal del precio falló; se intentará el respaldo móvil:', error);
  }
  if ((result.price !== null && result.price > 0) || result.availability === 'out_of_stock') {
    return result;
  }
  try {
    const data = await mobile(url);
    if (!data) {
      console.warn('El respaldo móvil no encontró un precio válido.');
      return result;
    }
    return data;
  } catch (error: unknown) {
    console.warn('No se pudo leer el precio mediante el respaldo móvil:', error);
    return result;
  }
}

export async function normalizeStoreUrl(
  input: string,
  fetcher: typeof fetch = fetch,
  validateUrl: (url: string) => Promise<URL> = validatePublicHttpUrl,
): Promise<string> {
  const parsed = await validateUrl(input);
  const store = getECommerceStore(parsed.toString());
  const needsResolution =
    store === 'unknown' ||
    (store === 'amazon' && !isAmazonDomain(parsed.hostname)) ||
    (store === 'mercado_libre' && !extractMercadoLibreId(parsed.toString()));
  if (!needsResolution) return canonicalizeStoreUrl(parsed.toString());

  try {
    let result = await fetchWithValidatedRedirects(parsed.toString(), {
      method: 'HEAD',
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(15_000),
    }, fetcher, validateUrl);
    if ([403, 405, 501].includes(result.response.status)) {
      await result.response.body?.cancel();
      result = await fetchWithValidatedRedirects(parsed.toString(), {
        method: 'GET',
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(15_000),
      }, fetcher, validateUrl);
    }
    await result.response.body?.cancel();
    return canonicalizeStoreUrl(result.url.toString());
  } catch (error: unknown) {
    if (!(error instanceof RedirectFetchError)) throw error;
    console.warn('No se pudo resolver el enlace por HTTP; se intentará con Playwright:', error);
    return parsed.toString();
  }
}

function findPreloadedPrice(value: unknown, depth = 0): ProductPageData | null {
  if (depth > 12 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPreloadedPrice(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  const priceField = record['price'] ?? record['current_price'];
  const nested = asRecord(priceField);
  const price = parsePrice(nested ? nested['value'] : priceField);
  if (price !== null && price > 0) {
    const currencyField = nested?.['currency_id'] ?? record['currency_id'];
    return {
      price,
      currency: typeof currencyField === 'string' ? currencyField : null,
      availability: null,
    };
  }
  for (const child of Object.values(record)) {
    const found = findPreloadedPrice(child, depth + 1);
    if (found) return found;
  }
  return null;
}

export function extractPreloadedStatePrice(html: string): ProductPageData | null {
  const marker = html.match(/__PRELOADED_STATE__\s*=\s*/);
  if (!marker || marker.index === undefined) return null;
  const rest = html.slice(marker.index + marker[0].length);
  const end = rest.search(/<\/script>/i);
  const raw = (end >= 0 ? rest.slice(0, end) : rest).trim().replace(/;\s*$/, '');
  try {
    const found = findPreloadedPrice(JSON.parse(raw) as unknown);
    if (found) return found;
  } catch {
    // El JSON puede venir truncado o con JS; se intenta con una expresión regular.
  }
  const loose = raw.match(
    /"(?:price|current_price)"\s*:\s*(?:\{[^{}]*?"value"\s*:\s*)?"?(\d+(?:\.\d+)?)"?/,
  );
  const price = parsePrice(loose?.[1] ?? null);
  if (price === null || price <= 0) return null;
  return {
    price,
    currency: raw.match(/"currency_id"\s*:\s*"([A-Z]{3})"/)?.[1] ?? null,
    availability: null,
  };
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
  const preloaded =
    structuredProduct?.price == null && meta.price === null
      ? extractPreloadedStatePrice(html)
      : null;
  return {
    price: structuredProduct?.price ?? meta.price ?? preloaded?.price ?? null,
    currency: structuredProduct?.currency ?? meta.currency ?? preloaded?.currency ?? null,
    availability:
      structuredProduct?.availability ??
      meta.availability ??
      readVisibleStockSignal(html),
  };
}
