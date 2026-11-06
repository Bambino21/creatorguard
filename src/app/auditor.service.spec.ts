import { AuditorService } from './auditor.service';

describe('AuditorService', () => {
  let service: AuditorService;

  beforeEach(() => {
    service = new AuditorService();
  });

  it.each([
    ['https://www.tiktok.com/@creator/video/123', 'tiktok'],
    ['HTTPS://youtu.be/abcdefghijk', 'youtube'],
    ['https://m.youtube.com/watch?v=abcdefghijk', 'youtube'],
    ['https://www.instagram.com/reel/123/', 'instagram'],
    ['https://fb.watch/abc123', 'facebook'],
    ['https://www.facebook.com/creator', 'facebook'],
    ['https://www.snapchat.com/spotlight/123', 'snapchat'],
    ['HTTPS://story.snap.com/test', 'snapchat'],
  ] as const)('identifies %s as %s', (url, plataforma) => {
    expect(service.obtenerPlataforma(url)).toBe(plataforma);
  });

  it.each(['', 'not a URL', 'https://tiktok.com.example.org/video/123'])(
    'returns desconocido for unsupported input %s',
    (url) => {
      expect(service.obtenerPlataforma(url)).toBe('desconocido');
    },
  );
});
