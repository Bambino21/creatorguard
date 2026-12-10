import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { fetchPublicPage } from '../safe-http';

describe('fetchPublicPage', () => {
  it('pins validated DNS addresses and validates every redirect', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://127.0.0.1/private' }).end();
      } else {
        res.end('hello');
      }
    }).listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const destinations: Array<{ hostname: unknown; host: unknown }> = [];
    const requestHttp: typeof request = (options, callback) => {
      destinations.push({ hostname: options.hostname, host: options.headers?.['Host'] });
      return request({ ...options, hostname: '127.0.0.1', port }, callback);
    };
    const resolve = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    try {
      const response = await fetchPublicPage('http://example.com/a', { resolve, requestHttp });
      expect(response.body.toString()).toBe('hello');
      expect(destinations).toEqual([{ hostname: '93.184.216.34', host: 'example.com' }]);
      await expect(fetchPublicPage('http://example.com/redirect', { resolve, requestHttp }))
        .rejects.toThrow('privadas o reservadas');
      expect(destinations).toHaveLength(2);
      resolve.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
      await expect(fetchPublicPage('http://example.com/', { resolve, requestHttp })).rejects.toThrow();
      expect(destinations).toHaveLength(2);
    } finally {
      await new Promise<void>((resolveClose, reject) =>
        server.close((error) => error ? reject(error) : resolveClose()));
    }
  });

  it('limits response size and DNS wait time', async () => {
    const server = createServer((_req, res) => res.end('too much data')).listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const requestHttp: typeof request = (options, callback) =>
      request({ ...options, hostname: '127.0.0.1', port }, callback);
    try {
      await expect(fetchPublicPage('http://example.com/', {
        resolve: async () => [{ address: '93.184.216.34', family: 4 }],
        requestHttp,
        maxBytes: 4,
      })).rejects.toThrow('tamaño permitido');
      await expect(fetchPublicPage('http://example.com/', {
        resolve: () => new Promise(() => {}),
        timeoutMs: 20,
      })).rejects.toThrow('tiempo de espera');
    } finally {
      await new Promise<void>((resolveClose, reject) =>
        server.close((error) => error ? reject(error) : resolveClose()));
    }
  });

  it('sends POST bodies with custom headers and refuses POST redirects', async () => {
    const received: Array<{ method?: string; type?: string; agent?: string; body: string }> = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        received.push({ method: req.method, type: req.headers['content-type'], agent: req.headers['user-agent'], body });
        if (req.url === '/redirect') res.writeHead(302, { location: 'http://example.com/' }).end();
        else res.end('{"ok":true}');
      });
    }).listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const requestHttp: typeof request = (options, callback) =>
      request({ ...options, hostname: '127.0.0.1', port }, callback);
    const resolve = async () => [{ address: '93.184.216.34', family: 4 as const }];
    try {
      const response = await fetchPublicPage('http://example.com/api', {
        resolve, requestHttp, method: 'POST', body: '{"a":"ñ"}',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'test-agent' },
      });
      expect(response.body.toString()).toBe('{"ok":true}');
      expect(received[0]).toEqual({ method: 'POST', type: 'application/json', agent: 'test-agent', body: '{"a":"ñ"}' });
      await expect(fetchPublicPage('http://example.com/redirect', { resolve, requestHttp, method: 'POST', body: '{}' }))
        .rejects.toThrow('POST');
    } finally {
      await new Promise<void>((resolveClose, reject) =>
        server.close((error) => error ? reject(error) : resolveClose()));
    }
  });

  it('pins TLS requests while preserving the original hostname for SNI', async () => {
    const server = createServer((_req, res) => res.end('ok')).listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const requestHttps: typeof request = (options, callback) => {
      expect(options.hostname).toBe('93.184.216.34');
      expect(options.servername).toBe('example.com');
      expect(options.headers?.['Host']).toBe('example.com');
      return request({ ...options, protocol: 'http:', hostname: '127.0.0.1', port }, callback);
    };
    try {
      await expect(fetchPublicPage('https://example.com/', {
        resolve: async () => [{ address: '93.184.216.34', family: 4 }],
        requestHttps,
      })).resolves.toMatchObject({ status: 200 });
    } finally {
      await new Promise<void>((resolveClose, reject) =>
        server.close((error) => error ? reject(error) : resolveClose()));
    }
  });
});
