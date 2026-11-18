import { expect, test } from 'vitest';
import { auditLink } from '../link-checker';

test('marks a link as ok when a 200 HTML page has no out-of-stock signal', async () => {
  const request = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    expect(init?.method).toBe('GET');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    return new Response('<html><body><p>Available now</p></body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  };

  await expect(auditLink('https://example.com', request)).resolves.toEqual({
    url: 'https://example.com',
    status: 'ok',
    isOutOfStock: false,
  });
});

test('detects an out-of-stock product in a successful HTML response', async () => {
  const request = async (): Promise<Response> =>
    new Response(
      '<html><body><main><h1>Producto Acme</h1><p>Actualmente agotado</p></main></body></html>',
      {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      },
    );

  await expect(auditLink('https://shop.example/product', request)).resolves.toEqual({
    url: 'https://shop.example/product',
    status: 'agotado',
    isOutOfStock: true,
  });
});

test.each([
  'out of stock',
  'currently unavailable',
  'agotado',
  'sin stock',
  'no disponible por el momento',
  'stock indisponible',
])('detects the explicit availability signal "%s"', async (signal) => {
  const request = async (): Promise<Response> =>
    new Response(`<html><body><p>${signal}</p></body></html>`, {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });

  await expect(auditLink('https://shop.example/product', request)).resolves.toMatchObject({
    status: 'agotado',
    isOutOfStock: true,
  });
});

test('ignores out-of-stock text inside scripts and non-page assets', async () => {
  const request = async (): Promise<Response> =>
    new Response(
      '<html><body><p>Available now</p><script>window.message = "out of stock"</script></body></html>',
      {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      },
    );

  await expect(auditLink('https://shop.example/product', request)).resolves.toMatchObject({
    status: 'ok',
    isOutOfStock: false,
  });
});

test.each([301, 302, 399])('marks a link as ok when HEAD returns redirect status %s', async (status) => {
  const request = async (): Promise<Response> => new Response(null, { status });

  await expect(auditLink('https://example.com/redirect', request)).resolves.toEqual({
    url: 'https://example.com/redirect',
    status: 'ok',
    isOutOfStock: false,
  });
});

test('marks a link as broken when the HEAD request returns an error status', async () => {
  const request = async (): Promise<Response> => new Response(null, { status: 404 });

  await expect(auditLink('https://example.com/missing', request)).resolves.toEqual({
    url: 'https://example.com/missing',
    status: 'roto',
    isOutOfStock: false,
  });
});

test('marks a link as broken when the request returns an HTTP 404', async () => {
  const request = async (): Promise<Response> => new Response(null, { status: 404 });

  await expect(auditLink('https://example.com/missing', request)).resolves.toEqual({
    url: 'https://example.com/missing',
    status: 'roto',
    isOutOfStock: false,
  });
});

test('marks a link as broken when the connection fails', async () => {
  const request = async (): Promise<Response> => {
    throw new Error('Connection failed');
  };

  await expect(auditLink('https://unreachable.example', request)).resolves.toEqual({
    url: 'https://unreachable.example',
    status: 'roto',
    isOutOfStock: false,
  });
});
