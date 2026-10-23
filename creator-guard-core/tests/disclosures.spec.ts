import { expect, test } from '@playwright/test';
import { hasLegalDisclosureRisk } from '../disclosures';

test('detects external brand links without an advertising disclosure', () => {
  expect(hasLegalDisclosureRisk('Mira este producto', ['https://brand.example/product'])).toBe(
    true,
  );
});

test('does not flag descriptions with any required disclosure', () => {
  const disclosures = ['#Publicidad', '#Ad', '#Patrocinio', '[Patrocinado]'];

  for (const disclosure of disclosures) {
    expect(
      hasLegalDisclosureRisk(`${disclosure} Mira este producto`, ['https://brand.example/product']),
    ).toBe(false);
  }
});

test('does not flag YouTube links as external brand links', () => {
  expect(hasLegalDisclosureRisk('Sin divulgación', ['https://www.youtube.com/watch?v=abc'])).toBe(
    false,
  );
});

test('detects external destinations wrapped in YouTube redirects', () => {
  const redirectUrl = `https://www.youtube.com/redirect?q=${encodeURIComponent('https://brand.example/product')}`;

  expect(hasLegalDisclosureRisk('Sin divulgación', [redirectUrl])).toBe(true);
});
