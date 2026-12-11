import { describe, expect, it } from 'vitest';
import {
  extractChannelVideoIds,
  extractFeedVideoIds,
  extractYouTubeChannelId,
  extractYouTubeDescription,
  buildInnerTubePlayerBody,
  extractInnerTubeVideoDetails,
} from '../mass-audit-extraction';

describe('YouTube InnerTube extraction', () => {
  it('builds the embedded web player request body', () => {
    expect(JSON.parse(buildInnerTubePlayerBody('abcdefghijk'))).toEqual({
      context: {
        client: { clientName: 'WEB_EMBEDDED_PLAYER', clientVersion: '1.20240723.01.00', hl: 'es', gl: 'MX' },
        thirdParty: { embedUrl: 'https://www.youtube.com/' },
      },
      videoId: 'abcdefghijk',
    });
    expect(() => buildInnerTubePlayerBody('bad')).toThrow();
  });

  it('reads title and description and rejects incomplete responses', () => {
    expect(extractInnerTubeVideoDetails(JSON.stringify({
      videoDetails: { title: 'Reseña', shortDescription: 'Mira https://shop.example #ad' },
    }))).toEqual({ title: 'Reseña', description: 'Mira https://shop.example #ad' });
    expect(() => extractInnerTubeVideoDetails('{"videoDetails":{}}')).toThrow();
    expect(() => extractInnerTubeVideoDetails('{"playabilityStatus":{}}')).toThrow();
  });
});

describe('YouTube public HTML extraction', () => {
  it('extracts valid channel identifiers and reports absent identifiers', () => {
    expect(extractYouTubeChannelId('{"externalId":"UCabcdefghijklmnopqrstuv"}'))
      .toBe('UCabcdefghijklmnopqrstuv');
    expect(() => extractYouTubeChannelId('{"channelId":"invalid"}')).toThrow();
  });

  it('reads and deduplicates video identifiers from the feed', () => {
    expect(extractFeedVideoIds(
      '<feed><yt:videoId>abcdefghijk</yt:videoId><yt:videoId>abcdefghijk</yt:videoId>' +
      '<yt:videoId>lmnopqrstuv</yt:videoId></feed>',
    )).toEqual(['abcdefghijk', 'lmnopqrstuv']);
  });

  it('reads video renderers in order and caps results at 50', () => {
    const contents = Array.from({ length: 60 }, (_, index) => ({
      videoRenderer: { videoId: String(index).padStart(11, '0') },
    }));
    const html = `var ytInitialData = ${JSON.stringify({ contents })};`;
    const ids = extractChannelVideoIds(html);
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe('00000000000');
    expect(ids[49]).toBe('00000000049');
  });

  it('reads full descriptions with escaped quotes and braces', () => {
    const description = 'Anuncio {especial}: "nuevo"\nhttps://example.com #publicidad';
    const html = `var ytInitialPlayerResponse = ${JSON.stringify({
      videoDetails: { shortDescription: description },
    })};`;
    expect(extractYouTubeDescription(html)).toBe(description);
    expect(extractYouTubeDescription('ytInitialPlayerResponse = {"videoDetails":{"shortDescription":""}};'))
      .toBe('');
    expect(() => extractYouTubeDescription('ytInitialPlayerResponse = {"videoDetails":{}};')).toThrow();
    expect(() => extractYouTubeDescription('ytInitialPlayerResponse = {"videoDetails":')).toThrow();
  });
});
