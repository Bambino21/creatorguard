const YOUTUBE_VIDEO_URL_REGEX =
  /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/watch\?(?:[^#\s]*&)?v=[\w-]{11}(?:[&#][^\s]*)?|(?:www\.|m\.)?youtube\.com\/(?:shorts|embed|live)\/[\w-]{11}(?:[?&#][^\s]*)?|youtu\.be\/[\w-]{11}(?:[?&#][^\s]*)?)$/i;
const TIKTOK_VIDEO_URL_REGEX =
  /^https?:\/\/(?:(?:www|m|vm|vt)\.)?tiktok\.com(?:\/[^?#\s]*)?(?:[?#][^\s]*)?$/i;

export type VideoPlatform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'snapchat';

function getAssignedJson(html: string, variableName: string): unknown {
  const assignment = new RegExp(`(?:var\\s+)?${variableName}\\s*=\\s*`).exec(html);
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
      const description = (playerMicroformatRenderer as Record<string, unknown>)['description'];
      if (description !== null && typeof description === 'object') {
        const simpleText = (description as Record<string, unknown>)['simpleText'];
        if (typeof simpleText === 'string' && simpleText.trim()) {
          return simpleText.trim();
        }
        const runs = (description as Record<string, unknown>)['runs'];
        if (Array.isArray(runs)) {
          const text = runs
            .flatMap((run) =>
              run !== null && typeof run === 'object' && 'text' in run &&
              typeof run.text === 'string'
                ? [run.text]
                : [],
            )
            .join('');
          if (text.trim()) {
            return text.trim();
          }
        }
      }
    }
  }

  return null;
}

export function extractYouTubeDescription(html: string): string | null {
  const playerResponse = getAssignedJson(html, 'ytInitialPlayerResponse');
  const descriptionFromPlayer = getYouTubeDescriptionFromResponse(playerResponse);
  if (descriptionFromPlayer) {
    return descriptionFromPlayer;
  }

  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    const name = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (name !== 'description' && name !== 'og:description') {
      continue;
    }

    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (content?.trim()) {
      return content
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .trim();
    }
  }

  return null;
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
