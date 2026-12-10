const CHANNEL_ID = /^UC[\w-]{22}$/;
const VIDEO_ID = /^[\w-]{11}$/;
const MAX_CHANNEL_VIDEOS = 50;

function embeddedJson(html: string, marker: RegExp): unknown {
  const match = marker.exec(html);
  if (!match) throw new Error('No se encontró el contenido esperado de YouTube.');
  const start = html.indexOf('{', match.index + match[0].length);
  if (start < 0) throw new Error('El contenido de YouTube no contiene un objeto JSON.');

  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < html.length; index += 1) {
    const character = html[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') {
      quoted = true;
    } else if (character === '{') {
      depth += 1;
    } else if (character === '}' && --depth === 0) {
      return JSON.parse(html.slice(start, index + 1)) as unknown;
    }
  }
  throw new Error('El contenido JSON de YouTube está incompleto.');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function extractYouTubeChannelId(html: string): string {
  const patterns = [
    /"externalId"\s*:\s*"(UC[\w-]{22})"/,
    /"channelId"\s*:\s*"(UC[\w-]{22})"/,
    /<meta\s+[^>]*itemprop=["']channelId["'][^>]*content=["'](UC[\w-]{22})["']/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match && CHANNEL_ID.test(match[1])) return match[1];
  }
  throw new Error('No se pudo identificar el canal de YouTube.');
}

export function extractFeedVideoIds(xml: string): string[] {
  const ids = new Set<string>();
  const pattern = /<yt:videoId>\s*([\w-]{11})\s*<\/yt:videoId>/g;
  for (const match of xml.matchAll(pattern)) {
    if (VIDEO_ID.test(match[1])) ids.add(match[1]);
    if (ids.size >= MAX_CHANNEL_VIDEOS) break;
  }
  return [...ids];
}

export function extractChannelVideoIds(html: string): string[] {
  const initialData = embeddedJson(html, /(?:var\s+)?ytInitialData\s*=\s*/);
  const ids = new Set<string>();
  const stack: unknown[] = [initialData];
  while (stack.length && ids.size < MAX_CHANNEL_VIDEOS) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      for (let index = item.length - 1; index >= 0; index -= 1) stack.push(item[index]);
    } else if (isRecord(item)) {
      const renderer = item['videoRenderer'];
      if (isRecord(renderer) && typeof renderer['videoId'] === 'string' &&
          VIDEO_ID.test(renderer['videoId'])) {
        ids.add(renderer['videoId']);
      }
      const children = Object.values(item);
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
    }
  }
  return [...ids];
}

export function extractYouTubeDescription(html: string): string {
  const response = embeddedJson(html, /(?:var\s+)?ytInitialPlayerResponse\s*=\s*/);
  if (!isRecord(response) || !isRecord(response['videoDetails']) ||
      typeof response['videoDetails']['shortDescription'] !== 'string') {
    throw new Error('YouTube no devolvió la descripción del video.');
  }
  return response['videoDetails']['shortDescription'];
}
