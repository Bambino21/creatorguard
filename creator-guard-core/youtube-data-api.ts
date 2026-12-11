import { extractHttpLinks } from './video-platform';

export interface YouTubeVideoDetails {
  title: string;
  description: string;
  links: string[];
}

interface YouTubeDataApiResponse {
  items?: Array<{
    snippet?: {
      title?: unknown;
      description?: unknown;
    };
  }>;
}

export const YOUTUBE_API_BATCH_SIZE = 50;

/**
 * Reads titles and descriptions in groups of up to 50 IDs (1 quota unit per group).
 * A failed group is skipped so those videos can use the free fallback.
 */
export async function fetchYouTubeDescriptionsBatch(
  videoIds: string[],
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<Map<string, { title: string; description: string }>> {
  const found = new Map<string, { title: string; description: string }>();
  const ids = [...new Set(videoIds)];
  for (let start = 0; start < ids.length; start += YOUTUBE_API_BATCH_SIZE) {
    const group = ids.slice(start, start + YOUTUBE_API_BATCH_SIZE);
    const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos');
    endpoint.searchParams.set('part', 'snippet');
    endpoint.searchParams.set('id', group.join(','));
    endpoint.searchParams.set('key', apiKey);
    try {
      const response = await fetcher(endpoint, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        console.warn(`YouTube Data API respondió con HTTP ${response.status}; se usará el respaldo gratuito.`);
        continue;
      }
      const payload: unknown = await response.json();
      const items = (payload as { items?: Array<{ id?: unknown; snippet?: { title?: unknown; description?: unknown } }> } | null)?.items;
      for (const item of Array.isArray(items) ? items : []) {
        if (typeof item?.id === 'string' && typeof item.snippet?.description === 'string') {
          found.set(item.id, {
            title: typeof item.snippet.title === 'string' ? item.snippet.title : '',
            description: item.snippet.description,
          });
        }
      }
    } catch (error: unknown) {
      console.warn('YouTube Data API falló; se usará el respaldo gratuito:', error);
    }
  }
  return found;
}

export async function fetchYouTubeVideoDetails(
  videoId: string,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<YouTubeVideoDetails> {
  const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos');
  endpoint.searchParams.set('part', 'snippet');
  endpoint.searchParams.set('id', videoId);
  endpoint.searchParams.set('key', apiKey);

  const response = await fetcher(endpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`YouTube Data API respondió con HTTP ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (payload === null || typeof payload !== 'object') {
    throw new Error('YouTube Data API devolvió una respuesta inválida.');
  }

  const items = (payload as YouTubeDataApiResponse).items;
  const video = items?.[0];
  if (!video) {
    throw new Error('YouTube Data API no encontró un video público con ese ID.');
  }

  const snippet = video.snippet;
  if (!snippet || typeof snippet.description !== 'string') {
    throw new Error('YouTube Data API no devolvió la descripción del video.');
  }

  const description = snippet.description.trim();
  return {
    title: typeof snippet.title === 'string' ? snippet.title.trim() : '',
    description,
    links: extractHttpLinks(description),
  };
}
