import { describe, expect, it, vi } from 'vitest';
import {
  extractAmazonPrice,
  extractProductPageData,
  fetchAmazonProductData,
  getECommerceStore,
  isAmazonBlockedHtml,
} from '../store-scrapers';

describe('store selection compatibility', () => {
  it.each([
    ['https://www.amazon.com.mx/dp/B000000001', 'amazon'],
    ['https://articulo.mercadolibre.com.mx/MLM-123', 'mercado_libre'],
    ['https://www.walmart.com.mx/ip/producto/123', 'walmart'],
    ['https://www.liverpool.com.mx/tienda/pdp/producto/123', 'liverpool'],
    ['https://www.aliexpress.com/item/1000001.html', 'aliexpress'],
    ['https://tienda.example/producto/123', 'unknown'],
  ] as const)('maps selector option URL %s to %s', (url, store) => {
    expect(getECommerceStore(url)).toBe(store);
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
    );
    expect(data.price).toBeNull();
    expect(blocked).toBe(true);
    const init = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(init.headers['Accept-Language']).toBe('es-MX,es;q=0.9');
    expect(init.headers['Sec-Fetch-Mode']).toBe('navigate');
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
