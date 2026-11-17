import { expect, test } from '@playwright/test';
import { auditLink } from '../link-checker';

test('marks a link as ok when the HEAD request returns status 200', async () => {
  const request = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    expect(init?.method).toBe('HEAD');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    return new Response(null, { status: 200 });
  };

  await expect(auditLink('https://example.com', request)).resolves.toEqual({
    url: 'https://example.com',
    status: 'ok',
  });
});

test.each([301, 302, 399])('marks a link as ok when HEAD returns redirect status %s', async (status) => {
  const request = async (): Promise<Response> => new Response(null, { status });

  await expect(auditLink('https://example.com/redirect', request)).resolves.toEqual({
    url: 'https://example.com/redirect',
    status: 'ok',
  });
});

test('marks a link as broken when the HEAD request returns an error status', async () => {
  const request = async (): Promise<Response> => new Response(null, { status: 404 });

  await expect(auditLink('https://example.com/missing', request)).resolves.toEqual({
    url: 'https://example.com/missing',
    status: 'roto',
  });
});

test('marks a link as broken when the connection fails', async () => {
  const request = async (): Promise<Response> => {
    throw new Error('Connection failed');
  };

  await expect(auditLink('https://unreachable.example', request)).resolves.toEqual({
    url: 'https://unreachable.example',
    status: 'roto',
  });
});
