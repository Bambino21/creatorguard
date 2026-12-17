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

export interface YouTubeChannelVideosPage {
  videos: Array<{ id: string; title: string; description: string; publishedAt?: string }>;
  nextPageToken: string | null;
  channelId: string;
}

export async function fetchYouTubeChannelVideosPage(
  channelId: string,
  apiKey: string,
  pageToken?: string,
  fetcher: typeof fetch = fetch,
): Promise<YouTubeChannelVideosPage> {
  const normalizedChannelId = channelId.trim();
  if (!normalizedChannelId) throw new Error('Se requiere el ID del canal de YouTube.');

  const channelEndpoint = new URL('https://www.googleapis.com/youtube/v3/channels');
  channelEndpoint.searchParams.set('part', 'contentDetails');
  channelEndpoint.searchParams.set('id', normalizedChannelId);
  channelEndpoint.searchParams.set('key', apiKey);
  const channelResponse = await fetcher(channelEndpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!channelResponse.ok) {
    throw new Error(`YouTube Data API respondió con HTTP ${channelResponse.status}.`);
  }
  const channelPayload: unknown = await channelResponse.json();
  const channel = (
    channelPayload as {
      items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: unknown } } }>;
    } | null
  )?.items?.[0];
  const uploadsPlaylistId =
    typeof channel?.contentDetails?.relatedPlaylists?.uploads === 'string'
      ? channel.contentDetails.relatedPlaylists.uploads
      : '';
  if (!uploadsPlaylistId) {
    throw new Error('YouTube Data API no encontró la playlist de videos del canal.');
  }

  const playlistEndpoint = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
  playlistEndpoint.searchParams.set('part', 'snippet');
  playlistEndpoint.searchParams.set('playlistId', uploadsPlaylistId);
  playlistEndpoint.searchParams.set('maxResults', '50');
  if (pageToken?.trim()) playlistEndpoint.searchParams.set('pageToken', pageToken.trim());
  playlistEndpoint.searchParams.set('key', apiKey);
  const playlistResponse = await fetcher(playlistEndpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!playlistResponse.ok) {
    throw new Error(`YouTube Data API respondió con HTTP ${playlistResponse.status}.`);
  }
  const playlistPayload: unknown = await playlistResponse.json();
  const playlistData = playlistPayload as {
    nextPageToken?: unknown;
    items?: Array<{
      snippet?: {
        resourceId?: { videoId?: unknown };
        title?: unknown;
        description?: unknown;
        publishedAt?: unknown;
      };
    }>;
  } | null;
  const videos = (Array.isArray(playlistData?.items) ? playlistData.items : []).flatMap((item) => {
    const id = item.snippet?.resourceId?.videoId;
    if (typeof id !== 'string') return [];
    return [{
      id,
      title: typeof item.snippet?.title === 'string' ? item.snippet.title : '',
      description: typeof item.snippet?.description === 'string' ? item.snippet.description : '',
      ...(typeof item.snippet?.publishedAt === 'string'
        ? { publishedAt: item.snippet.publishedAt }
        : {}),
    }];
  });
  return {
    videos,
    nextPageToken:
      typeof playlistData?.nextPageToken === 'string' ? playlistData.nextPageToken : null,
    channelId: normalizedChannelId,
  };
}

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
