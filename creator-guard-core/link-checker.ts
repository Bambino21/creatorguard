export interface AuditedLink {
  url: string;
  status: 'ok' | 'roto';
}

export async function auditLink(url: string, fetcher: typeof fetch = fetch): Promise<AuditedLink> {
  try {
    const response = await fetcher(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
    });

    return { url, status: response.status >= 200 && response.status < 400 ? 'ok' : 'roto' };
  } catch {
    return { url, status: 'roto' };
  }
}
