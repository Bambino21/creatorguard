const YOUTUBE_VIDEO_URL_REGEX =
  /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/watch\?(?:[^#\s]*&)?v=[\w-]{11}(?:[&#][^\s]*)?|(?:www\.|m\.)?youtube\.com\/(?:shorts|embed|live)\/[\w-]{11}(?:[?&#][^\s]*)?|youtu\.be\/[\w-]{11}(?:[?&#][^\s]*)?)$/i;
const TIKTOK_VIDEO_URL_REGEX =
  /^https?:\/\/(?:(?:www|m|vm|vt)\.)?tiktok\.com(?:\/[^?#\s]*)?(?:[?#][^\s]*)?$/i;

export type VideoPlatform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'snapchat';

function getAssignedJson(html: string, variableNames: string[]): unknown {
  const names = variableNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const assignment = new RegExp(
    `(?:(?:var|let|const)\\s+)?(?:window\\s*\\[\\s*["'](?:${names})["']\\s*\\]|(?:${names}))\\s*=\\s*`,
  ).exec(html);
  if (!assignment) {
    return null;
  }

  const start = assignment.index + assignment[0].length;
  if (html[start] !== '{') {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < html.length; index += 1) {
    const character = html[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
    } else if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, index + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function getTextValue(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.trim() || null;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record['content'] === 'string' && record['content'].trim()) {
      return record['content'].trim();
    }
    if (typeof record['simpleText'] === 'string' && record['simpleText'].trim()) {
      return record['simpleText'].trim();
    }
    if (Array.isArray(record['runs'])) {
      const text = record['runs']
        .flatMap((run) =>
          run !== null && typeof run === 'object' && 'text' in run &&
          typeof run.text === 'string'
            ? [run.text]
            : [],
        )
        .join('')
        .trim();
      return text || null;
    }
  }
  return null;
}

function getYouTubeDescriptionFromResponse(response: unknown): string | null {
  if (response === null || typeof response !== 'object') {
    return null;
  }

  const videoDetails = (response as Record<string, unknown>)['videoDetails'];
  if (videoDetails !== null && typeof videoDetails === 'object') {
    const description = (videoDetails as Record<string, unknown>)['shortDescription'];
    if (typeof description === 'string' && description.trim()) {
      return description.trim();
    }
  }

  const microformat = (response as Record<string, unknown>)['microformat'];
  if (microformat !== null && typeof microformat === 'object') {
    const playerMicroformatRenderer = (microformat as Record<string, unknown>)[
      'playerMicroformatRenderer'
    ];
    if (playerMicroformatRenderer !== null && typeof playerMicroformatRenderer === 'object') {
      const description = getTextValue(
        (playerMicroformatRenderer as Record<string, unknown>)['description'],
      );
      if (description) return description;
    }
  }

  return null;
}

function getYouTubeDescriptionFromInitialData(data: unknown): string | null {
  if (data === null || typeof data !== 'object') return null;

  const record = data as Record<string, unknown>;
  const secondaryInfo = record['videoSecondaryInfoRenderer'];
  if (secondaryInfo !== null && typeof secondaryInfo === 'object') {
    const secondary = secondaryInfo as Record<string, unknown>;
    const description = getTextValue(secondary['attributedDescription']) ??
      getTextValue(secondary['description']);
    if (description) return description;
  }
  const primaryInfo = record['videoPrimaryInfoRenderer'];
  if (primaryInfo !== null && typeof primaryInfo === 'object') {
    const description = getTextValue(
      (primaryInfo as Record<string, unknown>)['description'],
    );
    if (description) return description;
  }

  for (const child of Object.values(record)) {
    if (Array.isArray(child)) {
      for (const item of child) {
        const description = getYouTubeDescriptionFromInitialData(item);
        if (description) return description;
      }
    } else if (child !== null && typeof child === 'object') {
      const description = getYouTubeDescriptionFromInitialData(child);
      if (description) return description;
    }
  }
  return null;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number(decimal)),
    )
    .replace(/&#x([\da-f]+);/gi, (_match, hexadecimal: string) =>
      String.fromCodePoint(Number.parseInt(hexadecimal, 16)),
    );
}

function getMetaContent(html: string, acceptedNames: string[]): string | null {
  const accepted = new Set(acceptedNames.map((name) => name.toLowerCase()));
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const attributes = new Map<string, string>();
    for (const match of tag.matchAll(
      /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
    )) {
      attributes.set(
        (match[1] ?? '').toLowerCase(),
        decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? ''),
      );
    }
    const name = attributes.get('property') ?? attributes.get('name') ?? '';
    const itemprop = attributes.get('itemprop') ?? '';
    if (
      (accepted.has(name.toLowerCase()) || accepted.has(itemprop.toLowerCase())) &&
      attributes.get('content')?.trim()
    ) {
      return attributes.get('content')!.trim();
    }
  }
  return null;
}

function getJsonLdDescription(html: string): string | null {
  const scripts = html.match(/<script\b(?=[^>]*type=["']application\/ld\+json["'])[^>]*>[\s\S]*?<\/script>/gi) ?? [];
  for (const script of scripts) {
    const json = script.replace(/^<script\b[^>]*>|<\/script>$/gi, '').trim();
    try {
      const value: unknown = JSON.parse(json);
      const description = findJsonLdDescription(value);
      if (description) return description;
    } catch {
      continue;
    }
  }
  return null;
}

function findJsonLdDescription(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const description = findJsonLdDescription(item);
      if (description) return description;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;

  const record = value as Record<string, unknown>;
  const description = getTextValue(record['description']) ??
    getTextValue(record['articleBody']);
  if (description) return description;
  return findJsonLdDescription(record['@graph']);
}

export function extractYouTubeDescription(html: string): string | null {
  const playerResponse = getAssignedJson(html, ['ytInitialPlayerResponse']);
  const descriptionFromPlayer = getYouTubeDescriptionFromResponse(playerResponse);
  if (descriptionFromPlayer) {
    return descriptionFromPlayer;
  }

  const initialData = getAssignedJson(html, ['ytInitialData']);
  return (
    getYouTubeDescriptionFromInitialData(initialData) ??
    getMetaContent(html, ['og:description', 'description']) ??
    getJsonLdDescription(html)
  );
}

export function extractVideoDescriptionFromHtml(
  platform: VideoPlatform,
  html: string,
): string | null {
  if (platform === 'youtube') {
    return extractYouTubeDescription(html);
  }
  return [
    getMetaContent(html, ['og:description']),
    getMetaContent(html, ['twitter:description']),
    getMetaContent(html, ['description']),
    getJsonLdDescription(html),
  ].find((description): description is string => typeof description === 'string') ?? null;
}

export function extractSocialVideoMetadata(
  html: string,
  platform: VideoPlatform,
): { title: string; description: string | null } {
  const title = getMetaContent(html, [
    'og:title',
    'twitter:title',
    'title',
  ]) ?? /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const description = extractVideoDescriptionFromHtml(platform, html);
  return { title, description };
}

export function mergeOEmbedMetadata(
  title: string,
  description: string | null,
  payload: unknown,
): { title: string; description: string | null } {
  if (payload === null || typeof payload !== 'object') return { title, description };
  const record = payload as Record<string, unknown>;
  const oEmbedTitle = typeof record['title'] === 'string' ? record['title'].trim() : '';
  const oEmbedDescription = typeof record['description'] === 'string'
    ? record['description'].trim()
    : '';
  const html = typeof record['html'] === 'string' ? record['html'] : '';
  const combinedDescription = [description, oEmbedDescription, html]
    .filter((value, index, values): value is string =>
      typeof value === 'string' && value.trim().length > 0 &&
      values.indexOf(value) === index)
    .join('\n');
  return {
    title: title || oEmbedTitle,
    description: combinedDescription || null,
  };
}

export function extractHttpLinks(text: string): string[] {
  const candidates = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  return [
    ...new Set(
      candidates
        .map((candidate) => candidate.replace(/[.,!?;:)\]}]+$/g, ''))
        .filter((candidate) => {
          try {
            return ['http:', 'https:'].includes(new URL(candidate).protocol);
          } catch {
            return false;
          }
        }),
    ),
  ];
}

export function getVideoPlatform(url: string): VideoPlatform | null {
  let hostname: string;
  try {
    hostname = parsePublicHttpUrl(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }

  if (YOUTUBE_VIDEO_URL_REGEX.test(url)) {
    return 'youtube';
  }
  if (TIKTOK_VIDEO_URL_REGEX.test(url)) {
    return 'tiktok';
  }
  if (matchesPlatformDomain(hostname, ['instagram.com', 'instagr.am'])) {
    return 'instagram';
  }
  if (matchesPlatformDomain(hostname, ['facebook.com', 'fb.com', 'fb.watch'])) {
    return 'facebook';
  }
  if (matchesPlatformDomain(hostname, ['snapchat.com', 'snap.com'])) {
    return 'snapchat';
  }
  return null;
}

function matchesPlatformDomain(hostname: string, domains: string[]): boolean {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}
import { parsePublicHttpUrl } from './url-validation';
