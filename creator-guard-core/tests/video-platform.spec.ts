import { describe, expect, it } from 'vitest';
import {
  extractHttpLinks,
  extractSocialVideoMetadata,
  extractVideoDescriptionFromHtml,
  getVideoPlatform,
  type VideoPlatform,
} from '../video-platform';

const publicDescription = 'Revisa la información del producto en https://tienda.example/producto';

describe('social metadata cascade', () => {
  it('reads og title and description plus JSON-LD for social videos', () => {
    const metadata = extractSocialVideoMetadata(
      '<meta property="og:title" content="Review con #publicidad">' +
      '<meta property="og:description" content="Compra aquí https://shop.example/item #ad">' +
      '<script type="application/ld+json">{"description":"Fallback https://fallback.example"}</script>',
      'tiktok',
    );
    expect(metadata.title).toBe('Review con #publicidad');
    expect(metadata.description).toContain('#ad');
    expect(extractHttpLinks(metadata.description ?? '')).toContain('https://shop.example/item');
  });
});

describe('video platform URL detection', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abcdefghijk', 'youtube'],
    ['https://www.tiktok.com/@creador/video/1234567890123456789', 'tiktok'],
    ['https://www.instagram.com/reel/ABC123/', 'instagram'],
    ['https://www.facebook.com/watch/?v=123456789', 'facebook'],
    ['https://www.snapchat.com/spotlight/123456789', 'snapchat'],
  ] as const)('recognizes %s as %s', (url, platform) => {
    expect(getVideoPlatform(url)).toBe(platform);
  });
});

describe('public video description and link extraction fallbacks', () => {
  it.each([
    [
      'youtube',
      `<script>var ytInitialPlayerResponse = {"videoDetails":{"shortDescription":${JSON.stringify(publicDescription)}}};</script>`,
      publicDescription,
    ],
    [
      'youtube',
      `<script>var ytInitialData = {"contents":{"videoSecondaryInfoRenderer":{"attributedDescription":{"content":${JSON.stringify(publicDescription)}}}}};</script>`,
      publicDescription,
    ],
    [
      'youtube',
      '<meta property="og:description" content="Descripción pública de YouTube">',
      'Descripción pública',
    ],
    [
      'tiktok',
      '<meta property="og:description" content="Descripción pública de TikTok">',
      'Descripción pública',
    ],
    [
      'instagram',
      '<meta property="og:description" content="Descripción pública de Instagram">',
      'Descripción pública',
    ],
    [
      'facebook',
      '<meta name="description" content="Descripción pública de Facebook">',
      'Descripción pública',
    ],
    [
      'snapchat',
      '<meta name="twitter:description" content="Descripción pública de Snapchat">',
      'Descripción pública',
    ],
  ] as const)('extracts a usable %s public-page fallback', (platform, html, expected) => {
    const description = extractVideoDescriptionFromHtml(platform as VideoPlatform, html);
    expect(description).toContain(expected);
  });

  it('preserves description URLs for link auditing', () => {
    const html = `<meta property="og:description" content="${publicDescription}">`;
    const description = extractVideoDescriptionFromHtml('youtube', html);
    expect(description).toBe(publicDescription);
    expect(extractHttpLinks(description ?? '')).toEqual([
      'https://tienda.example/producto',
    ]);
  });

  it('does not treat a login/checkpoint page without description metadata as a description', () => {
    expect(
      extractVideoDescriptionFromHtml(
        'instagram',
        '<title>Inicia sesión • Instagram</title><main>Inicia sesión para continuar</main>',
      ),
    ).toBeNull();
  });
});
