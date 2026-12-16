import { describe, expect, it, vi } from 'vitest';
import {
  fetchYouTubeChannelVideosPage,
  fetchYouTubeDescriptionsBatch,
  fetchYouTubeVideoDetails,
} from '../youtube-data-api';

describe('YouTube channel uploads pagination', () => {
  it('requests 50 playlist items and returns pageToken and channelId', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU-channel' } } }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        nextPageToken: 'older-videos-token',
        items: Array.from({ length: 50 }, (_, index) => ({
          snippet: {
            resourceId: { videoId: `video-${index}` },
            title: `Video ${index}`,
            description: `Descripción ${index}`,
          },
        })),
      }), { status: 200 }));

    const result = await fetchYouTubeChannelVideosPage(
      'UCabcdefghijklmnopqrstuv',
      'test-key',
      undefined,
      fetcher,
    );

    expect(result.videos).toHaveLength(50);
    expect(result.nextPageToken).toBe('older-videos-token');
    expect(result.channelId).toBe('UCabcdefghijklmnopqrstuv');
    const playlistUrl = fetcher.mock.calls[1][0] as URL;
    expect(playlistUrl.searchParams.get('playlistId')).toBe('UU-channel');
    expect(playlistUrl.searchParams.get('maxResults')).toBe('50');
  });

  it('passes an optional pageToken to playlistItems', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU-channel' } } }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [], nextPageToken: null }), { status: 200 }));

    await fetchYouTubeChannelVideosPage('UCabcdefghijklmnopqrstuv', 'test-key', 'next-token', fetcher);
    const playlistUrl = fetcher.mock.calls[1][0] as URL;
    expect(playlistUrl.searchParams.get('pageToken')).toBe('next-token');
  });
});

describe('YouTube Data API v3 batch', () => {
  it('requests up to 50 ids per call and maps descriptions by id', async () => {
    const ids = Array.from({ length: 120 }, (_, n) => `id${String(n).padStart(9, '0')}`);
    const fetcher = vi.fn().mockImplementation(async (url: URL) => new Response(JSON.stringify({
      items: url.searchParams.get('id')!.split(',').map((id) => ({ id, snippet: { title: `T ${id}`, description: `D ${id}` } })),
    }), { status: 200 }));
    const result = await fetchYouTubeDescriptionsBatch(ids, 'key', fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect((fetcher.mock.calls[0][0] as URL).searchParams.get('id')!.split(',')).toHaveLength(50);
    expect(result.size).toBe(120);
    expect(result.get(ids[7])).toEqual({ title: `T ${ids[7]}`, description: `D ${ids[7]}` });
  });

  it('skips groups that fail (quota or network) without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const quota = vi.fn().mockResolvedValue(new Response('{"error":{"errors":[{"reason":"quotaExceeded"}]}}', { status: 403 }));
    expect((await fetchYouTubeDescriptionsBatch(['abcdefghijk'], 'key', quota)).size).toBe(0);
    const broken = vi.fn().mockRejectedValue(new Error('network'));
    expect((await fetchYouTubeDescriptionsBatch(['abcdefghijk'], 'key', broken)).size).toBe(0);
    warn.mockRestore();
  });
});

describe('YouTube Data API v3 extractor', () => {
  it('requests the official video snippet and extracts title, description, and links', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              snippet: {
                title: 'Review del producto',
                description:
                  'Mi reseña. Enlace: https://shop.example/item y más en https://brand.example/oferta',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await fetchYouTubeVideoDetails('abcdefghijk', 'test-api-key', fetcher);

    expect(fetcher).toHaveBeenCalledOnce();
    const [requestUrl, requestInit] = fetcher.mock.calls[0] as [URL, RequestInit];
    expect(requestUrl.origin + requestUrl.pathname).toBe(
      'https://www.googleapis.com/youtube/v3/videos',
    );
    expect(requestUrl.searchParams.get('part')).toBe('snippet');
    expect(requestUrl.searchParams.get('id')).toBe('abcdefghijk');
    expect(requestUrl.searchParams.get('key')).toBe('test-api-key');
    expect(requestInit.headers).toEqual({ Accept: 'application/json' });
    expect(result).toEqual({
      title: 'Review del producto',
      description:
        'Mi reseña. Enlace: https://shop.example/item y más en https://brand.example/oferta',
      links: ['https://shop.example/item', 'https://brand.example/oferta'],
    });
  });

  it('reports an API failure so the caller can fall back to HTML extraction', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('quota exceeded', { status: 403 }));

    await expect(
      fetchYouTubeVideoDetails('abcdefghijk', 'test-api-key', fetcher),
    ).rejects.toThrow('YouTube Data API respondió con HTTP 403.');
  });

  it('reports a video that was not found so the caller can fall back to HTML extraction', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(
      fetchYouTubeVideoDetails('abcdefghijk', 'test-api-key', fetcher),
    ).rejects.toThrow('YouTube Data API no encontró un video público con ese ID.');
  });

  it('rejects a found video with no description', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [{ snippet: { title: 'Video sin descripción' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(
      fetchYouTubeVideoDetails('abcdefghijk', 'test-api-key', fetcher),
    ).rejects.toThrow('YouTube Data API no devolvió la descripción del video.');
  });
});
