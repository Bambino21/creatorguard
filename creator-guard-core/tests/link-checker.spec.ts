import { expect, test, vi } from 'vitest';
import { auditLink } from '../link-checker';
import { parsePublicHttpUrl } from '../url-validation';

const allowPublicTestUrl = async (input: string): Promise<URL> => parsePublicHttpUrl(input);

test('marks a link as ok when a 200 HTML page has no out-of-stock signal', async () => {
  const request = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    expect(init?.method).toBe('GET');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    return new Response('<html><body><p>Available now</p></body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  };

  await expect(auditLink('https://example.com', request, allowPublicTestUrl)).resolves.toEqual({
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

  await expect(auditLink('https://shop.example/product', request, allowPublicTestUrl)).resolves.toEqual({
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

  await expect(auditLink('https://shop.example/product', request, allowPublicTestUrl)).resolves.toMatchObject({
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

  await expect(auditLink('https://shop.example/product', request, allowPublicTestUrl)).resolves.toMatchObject({
    status: 'ok',
    isOutOfStock: false,
  });
});

test.each([301, 302, 399])('marks a link as ok when HEAD returns redirect status %s', async (status) => {
  const request = async (): Promise<Response> => new Response(null, { status });

  await expect(auditLink('https://example.com/redirect', request, allowPublicTestUrl)).resolves.toEqual({
    url: 'https://example.com/redirect',
    status: 'ok',
    isOutOfStock: false,
  });
});

test('marks a link as broken when the HEAD request returns an error status', async () => {
  const request = async (): Promise<Response> => new Response(null, { status: 404 });

  await expect(auditLink('https://example.com/missing', request, allowPublicTestUrl)).resolves.toEqual({
    url: 'https://example.com/missing',
    status: 'roto',
    isOutOfStock: false,
  });
});

test('marks a link as broken when the request returns an HTTP 404', async () => {
  const request = async (): Promise<Response> => new Response(null, { status: 404 });

  await expect(auditLink('https://example.com/missing', request, allowPublicTestUrl)).resolves.toEqual({
    url: 'https://example.com/missing',
    status: 'roto',
    isOutOfStock: false,
  });
});

test('marks a link as broken when the connection fails', async () => {
  const request = async (): Promise<Response> => {
    throw new Error('Connection failed');
  };

  await expect(auditLink('https://unreachable.example', request, allowPublicTestUrl)).resolves.toEqual({
    url: 'https://unreachable.example',
    status: 'roto',
    isOutOfStock: false,
  });
});

test('does not fetch an initial URL rejected by the SSRF validator', async () => {
  const fetcher = vi.fn();
  const validateUrl = vi.fn().mockRejectedValue(new Error('private destination'));

  await expect(auditLink('http://127.0.0.1/', fetcher, validateUrl)).resolves.toEqual({
    url: 'http://127.0.0.1/',
    status: 'roto',
    isOutOfStock: false,
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('validates every redirect destination before following it', async () => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(null, {
      status: 302,
      headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
    }),
  );
  const validateUrl = vi
    .fn()
    .mockResolvedValueOnce(new URL('https://shop.example/product'))
    .mockRejectedValueOnce(new Error('private destination'));

  await expect(
    auditLink('https://shop.example/product', fetcher, validateUrl),
  ).resolves.toEqual({
    url: 'https://shop.example/product',
    status: 'roto',
    isOutOfStock: false,
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe('manual');
});
