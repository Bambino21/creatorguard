import { describe, expect, it, vi } from 'vitest';
import {
  createPriceMeasurementResult,
  dispatchPriceChangeAlert,
} from '../price-history';
import { extractHttpLinks, extractYouTubeDescription, getVideoPlatform } from '../video-platform';
import { enqueueDueLinkAudits, isLinkAuditDue } from '../link-audit-scheduler';

describe('periodic Link Auditor scheduling', () => {
  const now = new Date('2026-11-18T12:00:00Z');
  const interval = 7 * 24 * 60 * 60 * 1000;
  const due = {
    tipo: 'linkAuditor',
    status: 'PROCESADO',
    ultimaAuditoria: new Date(now.getTime() - interval),
  };

  it('checks the exact interval and legacy timestamps', () => {
    expect(isLinkAuditDue(due, now, interval)).toBe(true);
    expect(isLinkAuditDue({ ...due, ultimaAuditoria: new Date(now.getTime() - interval + 1) }, now, interval)).toBe(false);
    expect(isLinkAuditDue({ ...due, ultimaAuditoria: null, updatedAt: due.ultimaAuditoria }, now, interval)).toBe(true);
    expect(isLinkAuditDue({ tipo: 'linkAuditor', status: 'PROCESADO' }, now, interval)).toBe(true);
  });

  it('excludes disabled, pending, processing, and contract-only monitors', () => {
    for (const changes of [
      { recheckEnabled: false },
      { activo: false },
      { status: 'PENDIENTE' },
      { status: 'PROCESANDO' },
      { tipo: 'priceWatchdog' },
    ]) {
      expect(isLinkAuditDue({ ...due, ...changes }, now, interval)).toBe(false);
    }
    expect(isLinkAuditDue({ ...due, status: 'ERROR', fechaActualizacion: now }, now, interval)).toBe(false);
  });

  it('rechecks the current document in a transaction before enqueueing', async () => {
    const ref1 = { id: 'due' };
    const ref2 = { id: 'claimed' };
    const update = vi.fn();
    const transaction = {
      get: vi.fn(async (ref: { id: string }) => ({
        exists: true,
        data: () => ref.id === 'due' ? due : { ...due, status: 'PROCESANDO' },
      })),
      update,
    };
    const get = vi.fn().mockResolvedValue({
      docs: [ref1, ref2].map((ref) => ({ ref, data: () => due })),
    });
    const query = { where: vi.fn().mockReturnThis(), get };
    const db = {
      collection: vi.fn().mockReturnValue(query),
      runTransaction: vi.fn((callback) => callback(transaction)),
    };
    await expect(enqueueDueLinkAudits(db as never, interval, now)).resolves.toBe(1);
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(ref1, expect.objectContaining({ status: 'PENDIENTE' }));
  });
});

describe('getVideoPlatform', () => {
  it('detects YouTube video URLs', () => {
    expect(getVideoPlatform('https://www.youtube.com/watch?v=abcdefghijk')).toBe('youtube');
  });

  it('detects TikTok video URLs', () => {
    expect(getVideoPlatform('https://www.tiktok.com/@creator/video/123456789')).toBe('tiktok');
  });

  it.each([
    'https://instagram.com.evil.example/reel/123',
    'https://facebook.com@evil.example/post/123',
    'https://evil.example/?next=https://snapchat.com/spotlight/123',
    'file://instagram.com/reel/123',
  ])('rejects unsupported or lookalike video host %s', (url) => {
    expect(getVideoPlatform(url)).toBeNull();
  });

  it.each([
    ['https://sub.instagram.com/reel/123', 'instagram'],
    ['https://fb.watch/video-123', 'facebook'],
    ['https://spotlight.snapchat.com/video-123', 'snapchat'],
  ] as const)('accepts a valid platform hostname %s', (url, platform) => {
    expect(getVideoPlatform(url)).toBe(platform);
  });
});

describe('Price Watchdog history', () => {
  it('stores the first valid measurement and uses the expected price as baseline', () => {
    const date = new Date('2026-11-18T12:00:00Z');
    const result = createPriceMeasurementResult({
      currentPrice: 100,
      previousPrice: null,
      expectedPrice: 100,
      history: [],
      date,
      store: 'Amazon',
      userId: 'creator-1',
      url: 'https://shop.example/item',
    });

    expect(result.state).toEqual({
      historialPrecios: [{ precio: 100, fecha: date, tienda: 'Amazon' }],
      precioAnterior: 100,
      variacionPorcentual: 0,
      tendenciaPrecio: 'ESTABLE',
    });
    expect(result.alert).toBeNull();
  });

  it('appends a changed price, calculates trend, and sends the alert to the owner', async () => {
    const firstDate = new Date('2026-11-18T12:00:00Z');
    const secondDate = new Date('2026-11-19T12:00:00Z');
    const firstMeasurement = {
      precio: 100,
      fecha: firstDate,
      tienda: 'Amazon',
    };
    const result = createPriceMeasurementResult({
      currentPrice: 125,
      previousPrice: 100,
      expectedPrice: 90,
      history: [firstMeasurement],
      date: secondDate,
      store: 'Amazon',
      userId: 'creator-1',
      url: 'https://shop.example/item',
    });

    expect(result.state.historialPrecios).toEqual([
      firstMeasurement,
      { precio: 125, fecha: secondDate, tienda: 'Amazon' },
    ]);
    expect(result.state.precioAnterior).toBe(100);
    expect(result.state.variacionPorcentual).toBe(25);
    expect(result.state.tendenciaPrecio).toBe('SUBIO');
    expect(result.alert).toEqual({
      userId: 'creator-1',
      precioAnterior: 100,
      precioActual: 125,
      tienda: 'Amazon',
      url: 'https://shop.example/item',
      variacionPorcentual: 25,
      tendenciaPrecio: 'SUBIO',
    });

    const sendAlert = vi.fn().mockResolvedValue(undefined);
    await dispatchPriceChangeAlert(result.alert, sendAlert);
    expect(sendAlert).toHaveBeenCalledWith(
      'creator-1',
      'Alerta de cambio de precio',
      expect.stringContaining('cambió de 100 a 125 MXN'),
      { tipo: 'price_watchdog', url: 'https://shop.example/item' },
    );
  });

  it('keeps only the latest 20 price measurements', () => {
    const history = Array.from({ length: 20 }, (_, index) => ({
      precio: 100 + index,
      fecha: new Date(`2026-11-${String(index + 1).padStart(2, '0')}T12:00:00Z`),
      tienda: 'Amazon',
    }));

    const result = createPriceMeasurementResult({
      currentPrice: 200,
      previousPrice: 119,
      expectedPrice: 100,
      history,
      date: new Date('2026-12-01T12:00:00Z'),
      store: 'Amazon',
      userId: 'creator-1',
      url: 'https://shop.example/item',
    });

    expect(result.state.historialPrecios).toHaveLength(20);
    expect(result.state.historialPrecios[0]?.precio).toBe(101);
    expect(result.state.historialPrecios[19]?.precio).toBe(200);
  });
});

describe('YouTube description extraction', () => {
  it('extracts the description from ytInitialPlayerResponse when the player DOM is unavailable', () => {
    const html = `<html><script>var ytInitialPlayerResponse = {"videoDetails":{"shortDescription":"Review links: https://brand.example/deal. Thanks!"}};</script></html>`;

    expect(extractYouTubeDescription(html)).toBe(
      'Review links: https://brand.example/deal. Thanks!',
    );
  });

  it('falls back to the HTML description meta tag', () => {
    expect(
      extractYouTubeDescription(
        '<html><head><meta name="description" content="Sponsored &amp; reviewed"></head></html>',
      ),
    ).toBe('Sponsored & reviewed');
  });

  it('extracts unique HTTP links from a fallback description', () => {
    expect(
      extractHttpLinks('Visit https://brand.example/deal, then https://brand.example/deal!'),
    ).toEqual(['https://brand.example/deal']);
  });
});
