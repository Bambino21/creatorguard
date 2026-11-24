import { describe, expect, it, vi } from 'vitest';
import { fetchYouTubeVideoDetails } from '../youtube-data-api';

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
