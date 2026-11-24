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
