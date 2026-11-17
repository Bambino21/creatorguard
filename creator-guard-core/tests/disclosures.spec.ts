import { expect, test } from '@playwright/test';
import { hasLegalDisclosureRisk } from '../disclosures';

test('detects external brand links without an advertising disclosure', () => {
  expect(hasLegalDisclosureRisk('Mira este producto', ['https://brand.example/product'])).toBe(
    true,
  );
});

test('does not flag descriptions with any required disclosure', () => {
  const disclosures = [
    '#Ad',
    '#Ads',
    '#Patrocinio',
    '#Publicidad',
    '#Promo',
    'Patrocinado',
    'Sponsored by Acme',
    '#PublicidadPagada',
    '#Anuncio',
    '#Colab',
    '#Colaboracion',
  ];

  for (const disclosure of disclosures) {
    expect(
      hasLegalDisclosureRisk(`${disclosure} Mira este producto`, ['https://brand.example/product']),
    ).toBe(false);
  }
});

test('does not flag links from supported platform domains or their subdomains', () => {
  const platformLinks = [
    'https://www.youtube.com/watch?v=abc',
    'https://youtu.be/abc',
    'https://www.tiktok.com/@creator/video/123',
    'https://vm.tiktok.com/abc',
    'https://www.instagram.com/creator/',
    'https://www.facebook.com/creator',
    'https://fb.watch/video',
    'https://www.snapchat.com/spotlight/123',
    'https://snap.com/video',
    'https://mobile.twitter.com/creator',
    'https://x.com/creator',
    'https://creator.linktr.ee',
  ];

  for (const link of platformLinks) {
    expect(hasLegalDisclosureRisk('Sin divulgación', [link])).toBe(false);
  }
});

test('detects external destinations wrapped in YouTube redirects', () => {
  const redirectUrl = `https://www.youtube.com/redirect?q=${encodeURIComponent('https://brand.example/product')}`;

  expect(hasLegalDisclosureRisk('Sin divulgación', [redirectUrl])).toBe(true);
});

test('does not mistake lookalike domains for platform domains', () => {
  expect(hasLegalDisclosureRisk('Sin divulgación', ['https://youtube.com.brand.example/item'])).toBe(
    true,
  );
});

test('ignores malformed and non-web URLs', () => {
  expect(
    hasLegalDisclosureRisk('Sin divulgación', ['not a URL', 'javascript:alert(1)']),
  ).toBe(false);
});
