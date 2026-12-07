import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanMercadoLibreUrl,
  canonicalizeStoreUrl,
  extractAmazonPrice,
  extractMercadoLibreId,
  extractPreloadedStatePrice,
  extractProductPageData,
  fetchAmazonProductData,
  fetchMercadoLibreProductData,
  fetchProductHtmlViaProxy,
  fetchWithOptionalProxy,
  getECommerceStore,
  isAmazonBlockedHtml,
  normalizeStoreUrl,
} from '../store-scrapers';

const validateUrl = async (url: string) => new URL(url);

describe('store selection compatibility', () => {
  it.each([
    ['https://www.amazon.com.mx/dp/B000000001', 'amazon'],
    ['https://amzn.to/123', 'amazon'],
    ['https://a.co/d/example', 'amazon'],
    ['https://articulo.mercadolibre.com.mx/MLM-123', 'mercado_libre'],
    ['https://www.walmart.com.mx/ip/producto/123', 'walmart'],
    ['https://www.liverpool.com.mx/tienda/pdp/producto/123', 'liverpool'],
    ['https://www.aliexpress.com/item/1000001.html', 'aliexpress'],
    ['https://tienda.example/producto/123', 'unknown'],
  ] as const)('maps selector option URL %s to %s', (url, store) => {
    expect(getECommerceStore(url)).toBe(store);
  });
});

describe('store URL normalization', () => {
  it.each([
    ['https://www.amazon.com.mx/FIORETTO-producto/dp/B0BCFJMQ3B/ref=zg_bs?pd_rd_w=x&tag=y#tracking', 'https://www.amazon.com.mx/dp/B0BCFJMQ3B'],
    ['https://www.amazon.com/gp/product/b0bcfjmq3b?ref=x', 'https://www.amazon.com/dp/B0BCFJMQ3B'],
    ['https://www.mercadolibre.com.mx/x/p/MLM22645512?matt_tool=x#polycard_client=x', 'https://www.mercadolibre.com.mx/x/p/MLM22645512'],
    ['https://www.mercadolibre.com.mx/x?wid=MLM123456789&matt_tool=x', 'https://www.mercadolibre.com.mx/x?wid=MLM123456789'],
  ])('normalizes %s', (input, expected) => {
    expect(canonicalizeStoreUrl(input)).toBe(expected);
  });

  it('resolves a short affiliate chain before canonicalizing the product', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://www.amazon.com.mx/FIORETTO/dp/B0BCFJMQ3B?tag=foo' } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(normalizeStoreUrl('https://amzn.to/link', fetcher, validateUrl))
      .resolves.toBe('https://www.amazon.com.mx/dp/B0BCFJMQ3B');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'HEAD', redirect: 'manual' });
  });

  it('uses GET when a short-link server does not support HEAD', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://www.mercadolibre.com.mx/x/p/MLM22645512?matt_tool=x' } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(normalizeStoreUrl('https://short.example/link', fetcher, validateUrl))
      .resolves.toBe('https://www.mercadolibre.com.mx/x/p/MLM22645512');
    expect(fetcher.mock.calls[1][1].method).toBe('GET');
  });

  it('uses the original URL for browser fallback after a network failure', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(normalizeStoreUrl(
        'https://short.example/link',
        vi.fn().mockRejectedValue(new Error('network')),
        validateUrl,
      )).resolves.toBe('https://short.example/link');
      expect(warning).toHaveBeenCalledOnce();
    } finally {
      warning.mockRestore();
    }
  });

  it('uses the normalized Amazon URL to fetch an HTML price', async () => {
    const url = await normalizeStoreUrl(
      'https://www.amazon.com.mx/FIORETTO/dp/B0BCFJMQ3B/ref=zg_bs?pd_rd_w=x',
      vi.fn(),
      validateUrl,
    );
    const fetcher = vi.fn().mockResolvedValue(new Response(
      '<div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">$1,299.90</span></span></div>',
      { status: 200 },
    ));
    vi.stubEnv('SCRAPER_API_KEY', '');
    try {
      const { data } = await fetchAmazonProductData(url, fetcher, validateUrl);
      expect(data.price).toBe(1299.9);
      expect(fetcher.mock.calls[0][0]).toBe('https://www.amazon.com.mx/dp/B0BCFJMQ3B');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('Amazon México price extraction', () => {
  it('reads the a-offscreen price inside the core price block', () => {
    const html =
      '<div id="corePriceDisplay_desktop_feature_div"><span class="a-price a-text-price"><span class="a-offscreen">$2,499.00</span></span><span class="a-price"><span class="a-offscreen">$1,899.50</span></span></div>';
    expect(extractAmazonPrice(html).price).toBe(2499);
  });

  it('reads the legacy priceblock_ourprice element', () => {
    const html = '<span id="priceblock_ourprice" class="a-size-medium">MXN&nbsp;1,299.90</span>';
    expect(extractAmazonPrice(html).price).toBe(1299.9);
  });

  it('reads embedded priceAmount JSON and currency', () => {
    const html = '<script>{"priceAmount":349.5,"currencyCode":"MXN"}</script>';
    expect(extractAmazonPrice(html)).toMatchObject({ price: 349.5, currency: 'MXN' });
  });

  it.each([
    ['"priceAmount":1299.90', 1299.9],
    ['"displayPrice":"$1,299.90"', 1299.9],
  ])('reads desktop_buybox_group_1 %s', (field, expected) => {
    expect(extractAmazonPrice(`<script>{"desktop_buybox_group_1":{"offer":{${field}}}}</script>`).price).toBe(expected);
  });

  it('reads JSON-LD and og price metadata for Amazon', () => {
    expect(extractAmazonPrice('<script type="application/ld+json">{"@type":"Product","offers":{"price":"399.50","priceCurrency":"MXN"}}</script>').price).toBe(399.5);
    expect(extractAmazonPrice('<meta property="og:price:amount" content="299.90">').price).toBe(299.9);
  });

  it('falls back to meta tags', () => {
    expect(
      extractAmazonPrice('<meta property="product:price:amount" content="799.00">').price,
    ).toBe(799);
  });

  it('detects captcha pages and fetches with browser headers', async () => {
    const captcha = '<html>Escribe los caracteres que ves en esta imagen</html>';
    expect(isAmazonBlockedHtml(captcha)).toBe(true);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      url: 'https://www.amazon.com.mx/dp/B000000001',
      text: async () => captcha,
    })) as unknown as typeof fetch;
    const { data, blocked } = await fetchAmazonProductData(
      'https://www.amazon.com.mx/dp/B000000001',
      fetchMock,
      validateUrl,
    );
    expect(data.price).toBeNull();
    expect(blocked).toBe(true);
    const init = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(init.headers['Accept-Language']).toBe('es-MX,es;q=0.9');
    expect(init.headers['Sec-Fetch-Mode']).toBe('navigate');
  });
});

describe('Mercado Libre API extraction', () => {
  const jsonResponse = (body: unknown, ok = true) =>
    vi.fn(async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

  it.each([
    ['https://www.mercadolibre.com.mx/apple-iphone/p/MLM22645512', 'MLM22645512', 'product'],
    ['https://www.mercadolibre.com.mx/producto/p/MLM22645512?pdp_filters=x', 'MLM22645512', 'product'],
    ['https://articulo.mercadolibre.com.mx/MLM-123456789-silla-gamer-_JM', 'MLM123456789', 'item'],
    ['https://www.mercadolibre.com.ar/MLA-987654321-algo', 'MLA987654321', 'item'],
    ['https://www.mercadolibre.com.co/x/p/MCO1234567', 'MCO1234567', 'product'],
  ] as const)('detects the id in %s', (url, id, kind) => {
    expect(extractMercadoLibreId(url)).toEqual({ id, kind });
  });

  it('returns null for URLs without an id or other stores', () => {
    expect(extractMercadoLibreId('https://www.mercadolibre.com.mx/ofertas')).toBeNull();
    expect(extractMercadoLibreId('https://www.amazon.com.mx/dp/B000000001')).toBeNull();
  });

  it('reads buy_box_winner price from the catalog products API', async () => {
    const fetchMock = jsonResponse({
      id: 'MLM22645512',
      buy_box_winner: {
        price: 5499,
        currency_id: 'MXN',
        permalink: 'https://articulo.mercadolibre.com.mx/MLM-1-x',
      },
    });
    const data = await fetchMercadoLibreProductData(
      'https://www.mercadolibre.com.mx/apple/p/MLM22645512',
      fetchMock,
    );
    expect(data).toEqual({
      price: 5499,
      currency: 'MXN',
      availability: 'in_stock',
      permalink: 'https://articulo.mercadolibre.com.mx/MLM-1-x',
    });
    expect((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
      'https://api.mercadolibre.com/products/MLM22645512',
    );
  });

  it('reads price and stock from the items API for direct listings', async () => {
    const fetchMock = jsonResponse({
      price: 1299.9,
      currency_id: 'MXN',
      available_quantity: 0,
      status: 'active',
      permalink: 'https://articulo.mercadolibre.com.mx/MLM-123456789-silla',
    });
    const data = await fetchMercadoLibreProductData(
      'https://articulo.mercadolibre.com.mx/MLM-123456789-silla-gamer-_JM',
      fetchMock,
    );
    expect(data).toMatchObject({ price: 1299.9, availability: 'out_of_stock' });
    expect((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
      'https://api.mercadolibre.com/items/MLM123456789',
    );
  });

  it('returns null so the HTML fallback runs when the API has no price or fails', async () => {
    const url = 'https://www.mercadolibre.com.mx/x/p/MLM22645512';
    expect(
      await fetchMercadoLibreProductData(url, jsonResponse({ buy_box_winner: null })),
    ).toBeNull();
    expect(await fetchMercadoLibreProductData(url, jsonResponse({}, false))).toBeNull();
    const failing = vi.fn(async () => {
      throw new Error('network');
    }) as unknown as typeof fetch;
    expect(await fetchMercadoLibreProductData(url, failing)).toBeNull();
  });
  it('falls back (null) on 401/403 from the Mercado Libre API', async () => {
    const url = 'https://www.mercadolibre.com.mx/x/p/MLM22645512';
    for (const status of [401, 403]) {
      const mock = vi.fn(async () => ({
        ok: false,
        status,
        json: async () => ({ message: 'forbidden' }),
      })) as unknown as typeof fetch;
      expect(await fetchMercadoLibreProductData(url, mock)).toBeNull();
    }
  });

  it('strips tracking params and fragments from Mercado Libre URLs', () => {
    expect(
      cleanMercadoLibreUrl(
        'https://www.mercadolibre.com.mx/x/p/MLM22645512?pdp_filters=a:b#polycard_client=search',
      ),
    ).toBe('https://www.mercadolibre.com.mx/x/p/MLM22645512');
    expect(cleanMercadoLibreUrl('https://www.amazon.com.mx/dp/B1?th=1')).toBe(
      'https://www.amazon.com.mx/dp/B1?th=1',
    );
  });

  it('reads the price from __PRELOADED_STATE__ when no JSON-LD or meta exists', () => {
    const html =
      '<script>window.__PRELOADED_STATE__ = {"initialState":{"components":{"price":{"price":{"value":4599,"currency_id":"MXN"}}}}};</script>';
    expect(extractProductPageData(html)).toMatchObject({ price: 4599, currency: 'MXN' });
  });

  it('falls back to a loose regex for malformed __PRELOADED_STATE__', () => {
    const html =
      '<script>window.__PRELOADED_STATE__ = {"price":1250.5,"currency_id":"MXN", oops</script>';
    expect(extractPreloadedStatePrice(html)).toMatchObject({ price: 1250.5, currency: 'MXN' });
  });
});

describe('fetchWithOptionalProxy', () => {
  const okFetch = () =>
    vi.fn(async () => ({ ok: true, text: async () => '' })) as unknown as typeof fetch;
  const calls = (mock: typeof fetch) =>
    (mock as unknown as ReturnType<typeof vi.fn>).mock.calls;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('fetches directly with browser headers when SCRAPER_API_KEY is not set', async () => {
    vi.stubEnv('SCRAPER_API_KEY', '');
    const mock = okFetch();
    await fetchWithOptionalProxy('https://www.walmart.com.mx/ip/x/1', undefined, mock, validateUrl);
    expect(calls(mock)[0][0]).toBe('https://www.walmart.com.mx/ip/x/1');
    expect(calls(mock)[0][1].headers['Accept-Language']).toBe('es-MX,es;q=0.9');
  });

  it('routes through ScraperAPI with country_code=mx when the key is set', async () => {
    vi.stubEnv('SCRAPER_API_KEY', 'secret123');
    const mock = okFetch();
    const target = 'https://www.liverpool.com.mx/tienda/pdp/x/1?a=1&b=2';
    await fetchWithOptionalProxy(target, undefined, mock);
    expect(calls(mock)[0][0]).toBe(
      `https://api.scraperapi.com/?api_key=secret123&url=${encodeURIComponent(target)}&country_code=mx`,
    );
  });

  it('extracts Amazon prices through the proxy and skips the redirect check', async () => {
    vi.stubEnv('SCRAPER_API_KEY', 'k');
    const mock = vi.fn(async () => ({
      ok: true,
      url: 'https://api.scraperapi.com/?x',
      text: async () => '<span id="priceblock_ourprice">$999.00</span>',
    })) as unknown as typeof fetch;
    const { data } = await fetchAmazonProductData('https://www.amazon.com.mx/dp/B1', mock);
    expect(data.price).toBe(999);
  });

  it('fetchProductHtmlViaProxy returns null without a key and parses with one', async () => {
    const html = '<meta property="og:price:amount" content="150.00">';
    const mock = vi.fn(async () => ({ ok: true, text: async () => html })) as unknown as typeof fetch;
    vi.stubEnv('SCRAPER_API_KEY', '');
    expect(await fetchProductHtmlViaProxy('https://www.aliexpress.com/item/1.html', mock)).toBeNull();
    vi.stubEnv('SCRAPER_API_KEY', 'k');
    expect(
      await fetchProductHtmlViaProxy('https://www.aliexpress.com/item/1.html', mock),
    ).toMatchObject({ price: 150 });
  });
});

describe('structured and metadata product extraction', () => {
  it.each([
    [
      'Amazon',
      '<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"1,299.00","priceCurrency":"MXN","availability":"https://schema.org/InStock"}}</script>',
      { price: 1299, currency: 'MXN', availability: 'in_stock' },
    ],
    [
      'Mercado Libre',
      '<script type="application/ld+json">{"@graph":[{"@type":"Product","offers":{"price":"499.90","priceCurrency":"MXN","availability":"https://schema.org/OutOfStock"}}]}</script>',
      { price: 499.9, currency: 'MXN', availability: 'out_of_stock' },
    ],
    [
      'Walmart',
      '<meta content="1,234.50" property="product:price:amount"><meta content="MXN" property="product:price:currency"><meta content="in stock" property="product:availability">',
      { price: 1234.5, currency: 'MXN', availability: 'in_stock' },
    ],
    [
      'Liverpool',
      '<meta property="og:price:amount" content="2.499,99"><meta property="og:price:currency" content="MXN"><meta property="og:availability" content="InStock">',
      { price: 2499.99, currency: 'MXN', availability: 'in_stock' },
    ],
    [
      'AliExpress',
      '<meta itemprop="price" content="99.95"><meta itemprop="priceCurrency" content="MXN"><meta itemprop="availability" content="https://schema.org/InStock">',
      { price: 99.95, currency: 'MXN', availability: 'in_stock' },
    ],
    [
      'Otro / Enlace Directo',
      '<meta property="og:price:amount" content="350.00"><meta property="og:price:currency" content="MXN"><main>Actualmente agotado</main>',
      { price: 350, currency: 'MXN', availability: 'out_of_stock' },
    ],
  ] as const)(
    'extracts price and stock metadata for %s',
    (_storeName, html, expected) => {
      expect(extractProductPageData(html)).toEqual(expected);
    },
  );

  it('returns an empty result for blocked or unsupported product markup', () => {
    expect(extractProductPageData('<html><body>Access denied</body></html>')).toEqual({
      price: null,
      currency: null,
      availability: null,
    });
  });
});
