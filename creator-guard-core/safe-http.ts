import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage, RequestOptions } from 'node:http';
import type { LookupAddress } from 'node:dns';
import { parsePublicHttpUrl, validatePublicHttpUrl } from './url-validation';

type Resolver = (hostname: string) => Promise<LookupAddress[]>;
type Transport = (options: RequestOptions, callback: (response: IncomingMessage) => void) =>
  ReturnType<typeof httpRequest>;

export const MAX_HTTP_RESPONSE_BYTES = 25 * 1024 * 1024;

export interface SafeHttpResponse {
  status: number;
  headers: IncomingMessage['headers'];
  body: Buffer;
  url: string;
}

export async function fetchPublicPage(
  input: string,
  options: {
    resolve?: Resolver;
    requestHttp?: Transport;
    requestHttps?: Transport;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    method?: 'GET' | 'POST';
    body?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<SafeHttpResponse> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const maxBytes = options.maxBytes ?? MAX_HTTP_RESPONSE_BYTES;
  const maxRedirects = options.maxRedirects ?? 5;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
      !Number.isSafeInteger(maxRedirects) || maxRedirects < 0) {
    throw new Error('Los límites de la consulta HTTP no son válidos.');
  }
  const method = options.method ?? 'GET';
  const payload = options.body === undefined ? undefined : Buffer.from(options.body);
  const resolve = options.resolve ?? ((host) => lookup(host, { all: true, verbatim: true }));
  const deadline = AbortSignal.timeout(timeoutMs);
  let url = parsePublicHttpUrl(input);
  for (let redirects = 0; ; redirects += 1) {
    const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    let addresses: LookupAddress[];
    if (isIP(hostname)) {
      addresses = [{ address: hostname, family: isIP(hostname) }];
    } else {
      const results = await Promise.race([
        resolve(hostname),
        new Promise<never>((_, reject) => {
          if (deadline.aborted) reject(new Error('La consulta HTTP agotó el tiempo de espera.'));
          else deadline.addEventListener('abort', () => reject(new Error('La consulta HTTP agotó el tiempo de espera.')), { once: true });
        }),
      ]);
      await validatePublicHttpUrl(url.toString(), async () => results);
      addresses = results;
    }

    const address = addresses[0];
    if (!address) throw new Error('El destino no tiene direcciones disponibles.');
    const transport = url.protocol === 'https:'
      ? options.requestHttps ?? httpsRequest
      : options.requestHttp ?? httpRequest;
    const result = await new Promise<SafeHttpResponse>((resolveResponse, reject) => {
      const request = transport({
        protocol: url.protocol,
        hostname: address.address,
        family: address.family,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          Host: url.host,
          'User-Agent': 'Mozilla/5.0 (compatible; Vidoo/1.0)',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'es-MX,es;q=0.9',
          ...(payload ? { 'Content-Length': String(payload.length) } : {}),
          ...options.headers,
        },
        servername: isIP(hostname) ? undefined : hostname,
        signal: deadline,
        agent: false,
      }, (response) => {
        const status = response.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let length = 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          response.destroy();
          resolveResponse({ status, headers: response.headers, body: Buffer.alloc(0), url: url.toString() });
          return;
        }
        response.on('data', (chunk: Buffer | string) => {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          length += bytes.length;
          if (length > maxBytes) {
            const error = new Error('La respuesta HTTP excede el tamaño permitido.');
            reject(error);
            response.destroy(error);
          } else {
            chunks.push(bytes);
          }
        });
        response.once('error', reject);
        response.once('aborted', () => reject(new Error('La respuesta HTTP se interrumpió.')));
        response.once('end', () => resolveResponse({
          status, headers: response.headers, body: Buffer.concat(chunks), url: url.toString(),
        }));
      });
      request.once('error', reject);
      request.end(payload);
    });
    if (![301, 302, 303, 307, 308].includes(result.status)) return result;
    if (method !== 'GET') throw new Error('No se permiten redirecciones en peticiones POST.');
    if (redirects >= maxRedirects) throw new Error('Demasiadas redirecciones en la URL.');
    const location = result.headers.location;
    if (!location) throw new Error('La redirección no incluye una URL de destino.');
    url = parsePublicHttpUrl(new URL(location, url).toString());
  }
}
