import { describe, expect, it } from 'vitest';
import { getVideoPlatform } from '../video-platform';

describe('getVideoPlatform', () => {
  it('detects YouTube video URLs', () => {
    expect(getVideoPlatform('https://www.youtube.com/watch?v=abcdefghijk')).toBe('youtube');
  });

  it('detects TikTok video URLs', () => {
    expect(getVideoPlatform('https://www.tiktok.com/@creator/video/123456789')).toBe('tiktok');
  });
});
