import { isIP } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';

type DnsLookup = (hostname: string) => Promise<LookupAddress[]>;

function isPrivateIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true;
  }

  const [first, second, third] = octets;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second! >= 64 && second! <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second! >= 16 && second! <= 31) ||
    (first === 192 && second === 0 && (third === 0 || third === 2)) ||
    (first === 192 && second === 88 && third === 99) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) ||
    first! >= 224
  );
}

function getEmbeddedIpv4FromIpv6(address: string): string | undefined {
  const [left = '', right = '', extra] = address.toLowerCase().split('::');
  if (extra !== undefined) {
    return undefined;
  }

  const leftGroups = left ? left.split(':') : [];
  const rightGroups = right ? right.split(':') : [];
  const groups =
    address.includes('::')
      ? [...leftGroups, ...Array<string>(8 - leftGroups.length - rightGroups.length).fill('0'), ...rightGroups]
      : address.split(':');
  if (groups.length !== 8 || groups.slice(0, 5).some((group) => group !== '0')) {
    return undefined;
  }

  const ipv4Compatible = groups[5] === '0';
  const ipv4Mapped = groups[5]?.replace(/^0+/, '') === 'ffff';
  if (!ipv4Compatible && !ipv4Mapped) {
    return undefined;
  }

  const high = Number.parseInt(groups[6] ?? '', 16);
  const low = Number.parseInt(groups[7] ?? '', 16);
  if (
    !/^[\da-f]{1,4}$/i.test(groups[6] ?? '') ||
    !/^[\da-f]{1,4}$/i.test(groups[7] ?? '') ||
    !Number.isInteger(high) ||
    !Number.isInteger(low)
  ) {
    return undefined;
  }
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0] ?? '';
  if (
    !/^[23]/.test(normalized) ||
    normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith('ff') ||
    normalized.startsWith('2001::') ||
    /^2001:0*(?:0|db8):/.test(normalized) ||
    normalized.startsWith('2002:')
  ) {
    return true;
  }

  const embeddedIpv4 = getEmbeddedIpv4FromIpv6(normalized);
  if (embeddedIpv4) {
    return isPrivateIpv4(embeddedIpv4);
  }

  return false;
}

export function parsePublicHttpUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('URL inválida.');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Solo se permiten URLs con protocolo HTTP o HTTPS.');
  }
  if (url.username || url.password) {
    throw new Error('No se permiten credenciales dentro de la URL.');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'metadata' ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local')
  ) {
    throw new Error('No se permiten destinos locales o internos.');
  }

  const ipVersion = isIP(hostname);
  if (
    (ipVersion === 4 && isPrivateIpv4(hostname)) ||
    (ipVersion === 6 && isPrivateIpv6(hostname))
  ) {
    throw new Error('No se permiten direcciones IP privadas o reservadas.');
  }

  return url;
}

export async function validatePublicHttpUrl(
  input: string,
  dnsLookup: DnsLookup = (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<URL> {
  const url = parsePublicHttpUrl(input);
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');

  if (isIP(hostname)) {
    return url;
  }

  let addresses: LookupAddress[];
  try {
    addresses = await dnsLookup(hostname);
  } catch {
    throw new Error('No se pudo resolver el destino de la URL de forma segura.');
  }
  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => {
      const version = isIP(address);
      return (
        version === 0 ||
        (version === 4 && isPrivateIpv4(address)) ||
        (version === 6 && isPrivateIpv6(address))
      );
    })
  ) {
    throw new Error('El dominio resuelve a una dirección IP privada o reservada.');
  }

  return url;
}

export class RedirectFetchError extends Error {
  constructor(cause: unknown) {
    super('No se pudo consultar la URL durante la resolución de redirecciones.', { cause });
    this.name = 'RedirectFetchError';
  }
}

export async function fetchWithValidatedRedirects(
  input: string,
  init: RequestInit,
  fetcher: typeof fetch = fetch,
  validateUrl: (url: string) => Promise<URL> = validatePublicHttpUrl,
  maxRedirects = 5,
): Promise<{ response: Response; url: URL }> {
  let url = await validateUrl(input);
  for (let count = 0; ; count += 1) {
    let response: Response;
    try {
      response = await fetcher(url.toString(), { ...init, redirect: 'manual' });
    } catch (error: unknown) {
      throw new RedirectFetchError(error);
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url };
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) throw new Error('La redirección no incluye una URL de destino.');
    if (count >= maxRedirects) throw new Error('Demasiadas redirecciones en la URL.');
    url = await validateUrl(new URL(location, url).toString());
  }
}
