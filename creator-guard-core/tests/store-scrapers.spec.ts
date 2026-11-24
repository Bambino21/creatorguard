import { describe, expect, it } from 'vitest';
import {
  extractProductPageData,
  getECommerceStore,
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
