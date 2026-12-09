import 'dotenv/config';
import { chromium } from 'playwright-extra';
import stealthPlugin from 'puppeteer-extra-plugin-stealth';
import { type BrowserContext, type Page } from '@playwright/test';

// Activar el plugin de evasión de inmediato
chromium.use(stealthPlugin());

import { getApps, initializeApp } from 'firebase-admin/app';
import {
  FieldValue,
  getFirestore,
  Timestamp,
  type DocumentData,
  type DocumentSnapshot,
} from 'firebase-admin/firestore';
import path from 'node:path';
import { getFirebaseAdminConfiguration } from './firebase-admin-config';
import { assessLegalDisclosure } from './disclosures';
import {
  checkDueContracts,
  completeContractReview,
} from './brand-deal-tracker';
import { auditLink } from './link-checker';
import { validatePublicHttpUrl } from './url-validation';
import { NotificationService } from './services/notification-service';
import { StripePaymentService } from './services/stripe-payment-service';
import { createPriceMeasurementResult, dispatchPriceChangeAlert } from './price-history';
import {
  AMAZON_PRICE_SELECTORS,
  BROWSER_HEADERS,
  BROWSER_USER_AGENT,
  extractAmazonPrice,
  extractProductPageData,
  fetchAmazonProductData,
  fetchMercadoLibreProductData,
  fetchProductHtmlViaProxy,
  getECommerceStore,
  normalizeStoreUrl,
  withMobilePriceFallback,
  type StoreName,
} from './store-scrapers';
import {
  extractHttpLinks,
  extractVideoDescriptionFromHtml,
  getVideoPlatform,
  type VideoPlatform,
} from './video-platform';
import { fetchYouTubeVideoDetails } from './youtube-data-api';
import { enqueueDueLinkAudits } from './link-audit-scheduler';

const adminApp =
  getApps().find((app) => app.name === 'creatorGuardBot') ??
  initializeApp(getFirebaseAdminConfiguration(), 'creatorGuardBot');
const db = getFirestore(adminApp);
StripePaymentService.configureFirestore(db);
NotificationService.configureFirestore(db);

export interface PriceWatchdogResult {
  store: StoreName;
  detectedPrice: number | null;
  currency: string;
  isAvailable: boolean;
  blocked?: boolean;
}

// Producción: 360 minutos (6 horas). Desarrollo: define PRICE_WATCHDOG_INTERVAL_MINUTES=1.
const PRICE_WATCHDOG_INTERVAL_MINUTES = Number(
  process.env.PRICE_WATCHDOG_INTERVAL_MINUTES ?? 6 * 60,
);
if (
  !Number.isInteger(PRICE_WATCHDOG_INTERVAL_MINUTES) ||
  PRICE_WATCHDOG_INTERVAL_MINUTES < 1
) {
  throw new Error('PRICE_WATCHDOG_INTERVAL_MINUTES debe ser un entero positivo.');
}
const BRAND_DEAL_SCAN_INTERVAL_MS = Number(
  process.env.BRAND_DEAL_SCAN_INTERVAL_MS ?? 60 * 60 * 1000,
);
if (!Number.isSafeInteger(BRAND_DEAL_SCAN_INTERVAL_MS) || BRAND_DEAL_SCAN_INTERVAL_MS < 1) {
  throw new Error('BRAND_DEAL_SCAN_INTERVAL_MS debe ser un entero positivo.');
}
const LINK_AUDITOR_RECHECK_INTERVAL_MS = Number(
  process.env.LINK_AUDITOR_RECHECK_INTERVAL_MS ?? 7 * 24 * 60 * 60 * 1000,
);
if (!Number.isSafeInteger(LINK_AUDITOR_RECHECK_INTERVAL_MS) || LINK_AUDITOR_RECHECK_INTERVAL_MS < 1) {
  throw new Error('LINK_AUDITOR_RECHECK_INTERVAL_MS debe ser un entero positivo.');
}
const PRICE_PROCESSING_LEASE_MS = 5 * 60_000;

interface VideoPlatformSelectors {
  videoContainer: string[];
  description: string[];
  expandButton?: string[];
  channel: string[];
}

const VIDEO_PLATFORM_SELECTORS: Record<VideoPlatform, VideoPlatformSelectors> = {
  youtube: {
    videoContainer: ['ytd-watch-flexy'],
    description: [
      '#description-inline-expander',
      'ytd-text-inline-expander',
      'yt-attributed-string#content-text',
      '#description',
    ],
    expandButton: [
      '#description-inline-expander #expand',
      'tp-yt-paper-button#expand',
      'ytd-text-inline-expander #expand',
      '#expand',
    ],
    channel: ['ytd-video-owner-renderer a[href]'],
  },
  tiktok: {
    videoContainer: [
      '[data-e2e="browse-video"]',
      'article-video-card-container',
      '[data-e2e="user-post-item"]',
      'video',
    ],
    description: [
      '[data-e2e="browse-video-desc"]',
      '[data-e2e="video-desc"]',
      '[data-e2e="user-post-item-desc"]',
      'article-video-card-container',
      '[data-e2e="user-post-item"]',
    ],
    channel: [
      '[data-e2e="browse-username"] a[href]',
      '[data-e2e="user-post-item"] a[href*="/@"]',
      'a[href*="/@"]',
    ],
  },
  instagram: {
    videoContainer: ['article', 'main', 'div._aa61'],
    description: ['article span', 'h1', 'meta[property="og:description"]'],
    channel: ['header a[href]', 'a[href*="/p/"]'],
  },
  facebook: {
    videoContainer: ['[role="main"]', 'article', 'div[data-pagelet="FeedUnit_0"]'],
    description: ['div[dir="auto"]', 'meta[property="og:description"]'],
    channel: ['h2 a[href]', 'strong a[href]'],
  },
  snapchat: {
    videoContainer: ['main', '#main-content', '.spotlight-card'],
    description: ['h1', 'meta[property="og:title"]', 'span.description-text'],
    channel: ['a[href*="/profile/"]', '.username-link'],
  },
};


function getYouTubeVideoId(url: string): string | null {
  const parsedUrl = new URL(url);
  if (parsedUrl.hostname.toLowerCase() === 'youtu.be') {
    return parsedUrl.pathname.split('/')[1] ?? null;
  }

  const videoId = parsedUrl.searchParams.get('v');
  if (videoId) {
    return videoId;
  }

  return parsedUrl.pathname.split('/')[2] ?? null;
}

function getTikTokVideoId(url: string): string | null {
  const parsedUrl = new URL(url);
  return parsedUrl.pathname.match(/\/video\/(\d+)/)?.[1] ??
    parsedUrl.pathname.match(/\/(?:t\/)?([\w-]+)\/?$/)?.[1] ??
    null;
}

async function findFirstVisible(
  page: Awaited<ReturnType<BrowserContext['newPage']>>,
  selectors: string[],
): Promise<ReturnType<typeof page.locator> | null> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.isVisible().catch(() => false)) {
      return locator;
    }
  }
  return null;
}

async function waitForTikTokContainer(
  page: Awaited<ReturnType<BrowserContext['newPage']>>,
  selectors: string[],
  timeout: number,
): Promise<void> {
  const selectorCascade = selectors.join(', ');
  try {
    await page.waitForSelector(selectorCascade, { state: 'attached', timeout });
  } catch (error: unknown) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') {
      throw error;
    }

    await page.evaluate(() => window.scrollBy(0, 200));
    await page.waitForSelector(selectorCascade, { state: 'attached', timeout });
  }
}

function isTikTokLongVideoUrl(url: URL): boolean {
  return (
    (url.hostname === 'tiktok.com' || url.hostname === 'www.tiktok.com') &&
    /^\/@[^/]+\/video\/\d+/.test(url.pathname)
  );
}

async function detectAmazonAccessBlock(
  page: Awaited<ReturnType<BrowserContext['newPage']>>,
): Promise<void> {
  const hostname = new URL(page.url()).hostname.toLowerCase();
  const isAmazonDomain =
    /(^|\.)amazon\.(?:com|com\.mx|com\.br|com\.au|co\.uk|co\.jp|ca|de|es|fr|it|in|nl|se|pl|sg|ae|sa)$/i.test(
      hostname,
    );
  if (!isAmazonDomain) {
    return;
  }

  const pageText = await page.locator('body').innerText();
  if (
    pageText.includes('To discuss automated access to Amazon data') ||
    pageText.includes('Type the characters you see below')
  ) {
    await page.screenshot({ path: 'captcha-amazon.png' });
    throw new Error('Amazon arrojó un Captcha de bloqueo');
  }
}

function isPriceCheckDue(value: unknown, now: Date): boolean {
  if (value === undefined || value === null) {
    return true;
  }

  const nextCheck =
    value instanceof Date
      ? value
      : value instanceof Timestamp
        ? value.toDate()
        : undefined;

  return !nextCheck || nextCheck.getTime() <= now.getTime();
}

function isPriceProcessingLeaseExpired(value: unknown, now: Date): boolean {
  const startedAt =
    value instanceof Timestamp
      ? value.toDate()
      : value instanceof Date
        ? value
        : undefined;
  return (
    !startedAt ||
    !Number.isFinite(startedAt.getTime()) ||
    now.getTime() - startedAt.getTime() >= PRICE_PROCESSING_LEASE_MS
  );
}

async function claimPriceRequest(
  solicitud: DocumentSnapshot,
  force = false,
): Promise<DocumentData | null> {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(solicitud.ref);
    if (!snapshot.exists) return null;

    const data = snapshot.data();
    if (!data) return null;
    const now = new Date();
    const status = String(data['status']);
    if (
      status === 'PROCESANDO' &&
      !isPriceProcessingLeaseExpired(data['processingStartedAt'], now)
    ) {
      return null;
    }
    if (
      status !== 'PROCESANDO' &&
      status !== 'pendiente' &&
      status !== 'activo'
    ) {
      return null;
    }
    if (
      status !== 'PROCESANDO' &&
      !force &&
      !isPriceCheckDue(data['proximoChequeo'], now)
    ) {
      return null;
    }

    transaction.update(solicitud.ref, {
      status: 'PROCESANDO',
      processingStartedAt: Timestamp.now(),
    });
    return data;
  });
}

async function getFirstPriceText(page: Page, selectors: string[]): Promise<string | null> {
  for (const selector of selectors) {
    const element = page.locator(selector).first();
    if ((await element.count()) === 0) {
      continue;
    }

    const content = await element.getAttribute('content');
    const text = content ?? (await element.textContent());
    if (text?.trim()) {
      return text.trim();
    }
  }
  return null;
}

function parsePrice(text: string | null): number | null {
  if (!text) {
    return null;
  }

  let normalized = text.replace(/[^\d,.-]/g, '');
  if (!normalized) return null;
  if (normalized.includes(',') && normalized.includes('.')) {
    normalized =
      normalized.lastIndexOf(',') > normalized.lastIndexOf('.')
        ? normalized.replace(/\./g, '').replace(',', '.')
        : normalized.replace(/,/g, '');
  } else if (normalized.includes(',')) {
    normalized = /,\d{1,2}$/.test(normalized)
      ? normalized.replace(',', '.')
      : normalized.replace(/,/g, '');
  }
  const parsedPrice = Number(normalized);
  return Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : null;
}

export async function extractECommercePrice(
  url: string,
  getPage: () => Promise<Page>,
): Promise<PriceWatchdogResult> {
  let store = getECommerceStore(url);
  const result: PriceWatchdogResult = {
    store,
    detectedPrice: null,
    currency: 'MXN',
    isAvailable: false,
  };
  let notFound = false;

  try {
    url = await normalizeStoreUrl(url);
    store = getECommerceStore(url);
    result.store = store;

    if (store === 'amazon') {
      try {
        const { data, blocked } = await fetchAmazonProductData(url);
        if (blocked) result.blocked = true;
        if (data.price !== null) {
          result.detectedPrice = data.price;
          result.currency = data.currency ?? result.currency;
          result.isAvailable = data.availability !== 'out_of_stock';
          return result;
        }
      } catch (error: unknown) {
        console.warn(`Fetch de Amazon falló, usando Playwright (${url}):`, error);
      }
    }

    if (store === 'mercado_libre') {
      const apiData = await fetchMercadoLibreProductData(url);
      if (apiData) {
        result.detectedPrice = apiData.price;
        result.currency = apiData.currency ?? result.currency;
        result.isAvailable = apiData.availability !== 'out_of_stock';
        return result;
      }
    }

    if (store !== 'amazon') {
      const proxied = await fetchProductHtmlViaProxy(url);
      if (proxied) {
        result.detectedPrice = proxied.price;
        result.currency = proxied.currency ?? result.currency;
        result.isAvailable = proxied.availability !== 'out_of_stock';
        return result;
      }
    }

    const data = await withMobilePriceFallback(url, async () => {
      const page = await getPage();
      await protectPageRequests(page);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      if (response?.status() === 404) {
        notFound = true;
        result.blocked = false;
      }
      if ([401, 403, 429].includes(response?.status() ?? 0)) result.blocked = true;
      const resolvedStore = getECommerceStore(page.url());
      if (resolvedStore !== 'unknown') {
        store = resolvedStore;
        result.store = store;
      }
      const html = await page.content();
      if (!notFound && /captcha|verifica que eres humano|verify you are human|automated access/i.test(html)) {
        result.blocked = true;
      }
      const pageData =
        store === 'amazon' ? extractAmazonPrice(html) : extractProductPageData(html);
      let detectedPrice: number | null;

      if (store === 'amazon') {
        if (pageData.price === null) await detectAmazonAccessBlock(page);
        detectedPrice = parsePrice(await getFirstPriceText(page, AMAZON_PRICE_SELECTORS));
      } else if (store === 'mercado_libre') {
        const pageText = await page.locator('body').innerText();
        if (/stock indisponible/i.test(pageText)) {
          return { price: null, currency: pageData.currency, availability: 'out_of_stock' };
        }
        detectedPrice = parsePrice(
          await getFirstPriceText(page, [
            '.ui-pdp-price__second-line .andes-money-amount__fraction',
            '.ui-pdp-price .andes-money-amount__fraction',
          ]),
        );
      } else if (store === 'walmart') {
        detectedPrice = parsePrice(
          await getFirstPriceText(page, [
            '[data-testid="price-wrap"] .w_iUH7',
            '[itemprop="price"]',
          ]),
        );
      } else if (store === 'liverpool') {
        detectedPrice = parsePrice(
          await getFirstPriceText(page, [
            'p.a-product__paragraphQtyPrice',
            '#a-product__paragraphQtyPrice',
          ]),
        );
      } else {
        detectedPrice = parsePrice(
          await getFirstPriceText(page, [
            'meta[property="product:price:amount"]',
            'meta[property="og:price:amount"]',
            'meta[itemprop="price"]',
            '[itemprop="price"]',
            '[data-testid="price"]',
          ]),
        );
      }

      return { ...pageData, price: detectedPrice ?? pageData.price };
    }, undefined, undefined, () => { if (!notFound) result.blocked = true; });
    result.detectedPrice = data.price;
    result.currency = data.currency ?? result.currency;
    result.isAvailable = data.price !== null && data.availability !== 'out_of_stock';
  } catch (error: unknown) {
    console.error(`No se pudo extraer el precio de ${store} (${url}):`, error);
    result.detectedPrice = null;
    result.isAvailable = false;
  }

  return result;
}

async function protectPageRequests(page: Page): Promise<void> {
  await page.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (!/^https?:/i.test(requestUrl)) {
      await route.continue();
      return;
    }

    try {
      await validatePublicHttpUrl(requestUrl);
      await route.continue();
    } catch (error: unknown) {
      console.warn(`Se bloqueó una solicitud Playwright a un destino no permitido: ${requestUrl}`, error);
      await route.abort('blockedbyclient');
    }
  });
}

async function claimAuditRequest(
  solicitud: DocumentSnapshot,
): Promise<DocumentData | null> {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(solicitud.ref);
    if (!snapshot.exists) {
      return null;
    }

    const data = snapshot.data();
    if (!data) {
      return null;
    }

    const isMonitor = solicitud.ref.parent.id === 'monitores';
    const eligibleStatuses = isMonitor ? ['PENDIENTE'] : ['PENDING', 'pendiente'];
    if (
      !eligibleStatuses.includes(String(data['status'])) ||
      (isMonitor && data['tipo'] !== 'linkAuditor')
    ) {
      return null;
    }

    transaction.update(solicitud.ref, {
      status: 'PROCESANDO',
      fechaActualizacion: Timestamp.now(),
    });
    return data;
  });
}

async function main(
  context: BrowserContext | undefined,
  immediateRequest?: { monitorId: string; userId: string },
): Promise<void> {
  let ownedBrowser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let ownedContext: BrowserContext | undefined;
  const getContext = async (): Promise<BrowserContext> => {
    if (context) return context;
    if (ownedContext) return ownedContext;

    ownedBrowser = await chromium.launch({
      headless: process.env.HEADLESS !== 'false',
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    try {
      ownedContext = await ownedBrowser.newContext({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        viewport: { width: 1280, height: 720 },
      });
      return ownedContext;
    } catch (error: unknown) {
      await ownedBrowser.close();
      ownedBrowser = undefined;
      throw error;
    }
  };

  let solicitudes: DocumentSnapshot[];
  if (immediateRequest) {
    const snapshot = await db.collection('monitores').doc(immediateRequest.monitorId).get();
    const data = snapshot.data();
    solicitudes =
      snapshot.exists &&
      data?.['userId'] === immediateRequest.userId &&
      data?.['tipo'] === 'linkAuditor' &&
      data?.['status'] === 'PENDIENTE'
        ? [snapshot]
        : [];
  } else {
    console.log('Buscando hasta 10 monitores PENDIENTE de auditoría en Firestore...');
    const monitoresSnapshot = await db
      .collection('monitores')
      .where('status', '==', 'PENDIENTE')
      .where('tipo', '==', 'linkAuditor')
      .limit(10)
      .get();
    solicitudes = monitoresSnapshot.docs;

    if (solicitudes.length < 10) {
      const solicitudesSnapshot = await db
        .collection('solicitudes_auditoria')
        .where('status', '==', 'PENDING')
        .limit(10 - solicitudes.length)
        .get();
      solicitudes = [...solicitudes, ...solicitudesSnapshot.docs];
    }

    if (solicitudes.length < 10) {
      const solicitudesAntiguas = await db
        .collection('solicitudes_auditoria')
        .where('status', '==', 'pendiente')
        .limit(10 - solicitudes.length)
        .get();
      solicitudes = [...solicitudes, ...solicitudesAntiguas.docs];
    }
  }

  if (solicitudes.length === 0) {
    console.log('No hay solicitudes pendientes para procesar.');
    return;
  }

  for (const solicitud of solicitudes) {
    let solicitudData: DocumentData | null;
    try {
      solicitudData = await claimAuditRequest(solicitud);
    } catch (error: unknown) {
      console.error(`No se pudo reclamar la solicitud ${solicitud.id}:`, error);
      continue;
    }
    if (!solicitudData) {
      console.log(`La solicitud ${solicitud.id} ya fue reclamada o dejó de estar pendiente.`);
      continue;
    }

    let platform: VideoPlatform | null = null;
    let page: Awaited<ReturnType<BrowserContext['newPage']>> | undefined;

    try {
      const userId = solicitudData['userId'];
      if (typeof userId !== 'string' || !userId.trim()) {
        throw new Error('La solicitud de auditoría no contiene un userId válido.');
      }

      const urlVideoOriginal = solicitudData['url'] ?? solicitudData['urlVideo'];
      const urlVideo =
        typeof urlVideoOriginal === 'string' ? urlVideoOriginal.trim() : '';
      await validatePublicHttpUrl(urlVideo);
      platform = getVideoPlatform(urlVideo);
      if (!platform) {
        throw new Error('URL de video no válida');
      }

      const selectors = VIDEO_PLATFORM_SELECTORS[platform];
      console.log(`Procesando solicitud ${solicitud.id} (${platform}): ${urlVideo}`);
      let descriptionText = '';
      let videoTitle: string | null = null;
      const links: string[] = [];
      const youtubeApiKey = process.env.YOUTUBE_API_KEY?.trim();
      if (platform === 'youtube' && youtubeApiKey) {
        try {
          const videoDetails = await fetchYouTubeVideoDetails(
            getYouTubeVideoId(urlVideo) ?? '',
            youtubeApiKey,
          );
          descriptionText = videoDetails.description;
          videoTitle = videoDetails.title || null;
          links.push(...videoDetails.links);
          console.info(`Descripción de YouTube extraída mediante Data API: ${videoTitle ?? 'sin título'}`);
        } catch (error: unknown) {
          console.warn(
            'YouTube Data API falló; se intentará la extracción HTML con Playwright:',
            error,
          );
        }
      }

      if (!descriptionText) {
        page = await (await getContext()).newPage();
        page.setDefaultTimeout(10_000);
        page.setDefaultNavigationTimeout(20_000);
        await page.setExtraHTTPHeaders({ 'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8' });
        await protectPageRequests(page);
        await page.goto(urlVideo, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        descriptionText =
          extractVideoDescriptionFromHtml(platform, await page.content()) ?? '';

        if (platform === 'tiktok') {
          await page.screenshot({ path: path.resolve(process.cwd(), 'debug-tiktok-view.png') });
          console.log('[Playwright] Título de la página de TikTok:', await page.title());

          const loginModalCloseButton = page.locator('#login-modal-close-button').first();
          if (await loginModalCloseButton.isVisible()) {
            throw new Error(
              'TikTok requiere inicio de sesión; la auditoría se detuvo sin omitir la pantalla de acceso.',
            );
          }

          const requestedUrl = new URL(urlVideo);
          const isTikTokShortLink =
            requestedUrl.hostname === 'vm.tiktok.com' ||
            requestedUrl.hostname === 'vt.tiktok.com' ||
            requestedUrl.pathname.startsWith('/t/');
          if (isTikTokShortLink) {
            await page.waitForURL((url) => isTikTokLongVideoUrl(url), { timeout: 8_000 });
          }
          if (!descriptionText) {
            try {
              await waitForTikTokContainer(
                page,
                ['[data-e2e="browse-video"]', 'video', ...selectors.videoContainer],
                10_000,
              );
              descriptionText =
                extractVideoDescriptionFromHtml(platform, await page.content()) ?? '';
            } catch (error: unknown) {
              descriptionText =
                extractVideoDescriptionFromHtml(platform, await page.content()) ?? '';
              if (!descriptionText) throw error;
              console.warn(
                'TikTok no expuso el contenedor; se usará la descripción pública de metadatos.',
              );
            }
          }
        }

        if (
          !descriptionText &&
          (platform === 'instagram' || platform === 'facebook' || platform === 'snapchat')
        ) {
          console.log(`[Playwright] Ejecutando extractor para la plataforma: ${platform}`);

          descriptionText = await page.evaluate((sel) => {
            const metaDesc =
              document.querySelector('meta[property="og:description"]') ||
              document.querySelector('meta[name="description"]');
            if (metaDesc) {
              const content = metaDesc.getAttribute('content');
              if (content && content.trim().length > 0) return content.trim();
            }

            for (const selector of sel.description) {
              const element = document.querySelector(selector);
              if (element && element.textContent) {
                return element.textContent.trim();
              }
            }
            return '';
          }, selectors);
        }

        const videoContainer = await findFirstVisible(page, selectors.videoContainer);
        const descriptionLocator =
          (await findFirstVisible(page, selectors.description)) ??
          (platform === 'tiktok' ? videoContainer : null);
        if (!videoContainer && platform === 'tiktok' && !descriptionText) {
          throw new Error(`No se encontró el contenedor del video de ${platform}.`);
        }

        if (selectors.expandButton) {
          const expandButton = await findFirstVisible(page, selectors.expandButton);
          if (expandButton) {
            await expandButton.click();
          }
        }

        if (!descriptionText) {
          if (!descriptionLocator && platform === 'tiktok') {
            throw new Error(`No se encontró la descripción del video de ${platform}.`);
          }

          if (descriptionLocator) {
            descriptionText = await descriptionLocator.innerText();
          }
        }
        const linkContainer = descriptionLocator ?? videoContainer ?? page.locator('body');
        const rawAnchors = await linkContainer
          .locator('a[href]')
          .evaluateAll((anchors) => anchors.map((anchor) => (anchor as HTMLAnchorElement).href));
        links.push(
          ...rawAnchors.filter(
            (href): href is string =>
              href.startsWith('http://') || href.startsWith('https://'),
          ),
        );
      }

    if (!descriptionText.trim()) {
      throw new Error(
        `No se pudo extraer la descripción pública de ${platform}. La página puede requerir inicio de sesión, no exponer metadatos o haber bloqueado la lectura automatizada.`,
      );
    }

    links.push(...extractHttpLinks(descriptionText));
    const uniqueLinks = [...new Set(links)];

    const eCommercePriceChecks = await Promise.all(
      uniqueLinks
        .filter((link: string) => getECommerceStore(link) !== 'unknown')
        .map(async (link: string) => {
          await validatePublicHttpUrl(link);
          let pricePage: Page | undefined;
          try {
            const priceResult = await extractECommercePrice(link, async () => {
              pricePage = await (await getContext()).newPage();
              return pricePage;
            });
            let expectedPrice: number | null = null;
            try {
              const matchingMonitors = await db
                .collection('solicitudes_precios')
                .where('urlVideo', '==', link)
                .where('userId', '==', userId)
                .limit(1)
                .get();
              const value = matchingMonitors.docs[0]?.data()['precioEsperado'];
              if (typeof value === 'number' && Number.isFinite(value)) {
                expectedPrice = value;
              }
            } catch (error: unknown) {
              console.error(`No se pudo consultar el precio esperado para ${link}:`, error);
            }

            const triggerPriceAlert =
              expectedPrice !== null &&
              priceResult.detectedPrice !== null &&
              priceResult.detectedPrice !== expectedPrice;
            if (triggerPriceAlert) {
              const userId = solicitudData['userId'];
              if (typeof userId === 'string') {
                await NotificationService.sendAlert(
                  userId,
                  'Alerta de cambio de precio',
                  `${priceResult.store}: el precio detectado para ${link} cambió de ${expectedPrice} a ${priceResult.detectedPrice} ${priceResult.currency}.`,
                  { tipo: 'link_auditor_price', url: link },
                );
              } else {
                console.warn(
                  `No se envió la alerta de precio para ${link}: la solicitud no tiene userId válido.`,
                );
              }
            }

            return {
              url: link,
              ...priceResult,
              expectedPrice,
              triggerPriceAlert,
            };
          } finally {
            try {
              await pricePage?.close();
            } catch (error: unknown) {
              console.error(`No se pudo cerrar la pestaña de precio para ${link}:`, error);
            }
          }
        }),
    );

    let videoId = '';
    if (platform === 'youtube') {
      videoId = getYouTubeVideoId(urlVideo) || '';
    } else if (platform === 'tiktok') {
      videoId = getTikTokVideoId(page?.url() ?? urlVideo) || getTikTokVideoId(urlVideo) || '';
    } else {
      const pathParts = new URL(urlVideo).pathname.split('/').filter(Boolean);
      videoId = pathParts[pathParts.length - 1] || 'post_auditado';
    }


      const channel = page ? await findFirstVisible(page, selectors.channel) : null;
      const channelHref = channel ? await channel.getAttribute('href') : null;
      const channelUrl = channelHref
        ? new URL(channelHref, page?.url() ?? urlVideo).href
        : new URL(urlVideo).origin;
      const auditedLinks = await Promise.all(uniqueLinks.map((link) => auditLink(link)));
      const brokenLinks = auditedLinks.filter((link) => link.status === 'roto').length;
      const outOfStockLinks = auditedLinks.filter((link) => link.isOutOfStock).length;
      const legalAssessment = assessLegalDisclosure(descriptionText, links);
      const legalRisk = legalAssessment.legalRisk;
      const warnings = [];
      if (brokenLinks > 0) {
        warnings.push(
          `Se detectaron ${brokenLinks} enlace${brokenLinks === 1 ? '' : 's'} roto${brokenLinks === 1 ? '' : 's'}.`,
        );
      }
      if (outOfStockLinks > 0) {
        warnings.push(
          `Productos agotados: ${outOfStockLinks} — estás perdiendo comisiones.`,
        );
      }
      if (legalAssessment.mensajeLegal) {
        warnings.push(legalAssessment.mensajeLegal);
      }
      const triggerPriceAlert = eCommercePriceChecks.some((check) => check.triggerPriceAlert);
      if (triggerPriceAlert) {
        warnings.push('El precio detectado difiere del precio esperado en Price Watchdog.');
      }
      const scanRecord = {
        userId,
        videoId,
        plataforma: platform,
        tipo: 'linkAuditor',
        channelUrl,
        title: videoTitle,
        links: auditedLinks,
        brokenLinks,
        enlacesAgotados: outOfStockLinks,
        description: descriptionText,
        timestamp: Timestamp.now(),
        hasErrors: brokenLinks > 0 || outOfStockLinks > 0 || legalRisk,
        legalRisk,
        nivelRiesgo: legalRisk ? 'ALTO' : 'BAJO',
        mensajeLegal: legalAssessment.mensajeLegal,
        sugerenciaLegal: legalAssessment.sugerenciaLegal,
        eCommercePriceChecks,
        triggerPriceAlert,
        warningMessage: warnings.length > 0 ? warnings.join(' ') : null,
      };
      console.log('Enlaces encontrados en la descripción:');
      for (const link of auditedLinks) {
        console.log(`${link.url} — ${link.status}`);
      }
      const reportReference = await db.collection('scans_history').add(scanRecord);
      console.log(`Reporte guardado en Firestore. ID del documento: ${reportReference.id}`);
      await solicitud.ref.update({
        userId,
        status: 'PROCESADO',
        resultadoLegal: legalRisk ? 'RIESGO' : 'SEGURO',
        nivelRiesgo: legalRisk ? 'ALTO' : 'BAJO',
        mensajeLegal: legalAssessment.mensajeLegal,
        sugerenciaLegal: legalAssessment.sugerenciaLegal,
        enlacesTotales: auditedLinks.length,
        enlacesRotos: brokenLinks,
        enlacesAgotados: outOfStockLinks,
        videoUrl: urlVideo,
        descripcionVideo: descriptionText,
        tituloVideo: videoTitle,
        enlacesDetectados: auditedLinks.map((link) => link.url),
        warningMessage: scanRecord.warningMessage,
        mensajeError: null,
        errorMessage: null,
        reportId: reportReference.id,
        ultimaAuditoria: Timestamp.now(),
        fechaActualizacion: Timestamp.now(),
      });
      console.log(
        `Solicitud ${solicitud.id} marcada como PROCESADO con el reporte ${reportReference.id}.`,
      );
      const contractReviewIds = Array.isArray(solicitudData['contratosPendientesRevision'])
        ? solicitudData['contratosPendientesRevision'].filter(
            (contractId): contractId is string =>
              typeof contractId === 'string' && contractId.trim().length > 0,
          )
        : [];
      for (const contractId of contractReviewIds) {
        try {
          await completeContractReview(db, {
            contractId,
            monitorId: solicitud.id,
            userId,
            description: descriptionText,
            auditedLinks,
            videoUrl: urlVideo,
          });
        } catch (error: unknown) {
          console.error(
            `No se pudo completar la revisión fresca del contrato ${contractId}:`,
            error,
          );
          throw error;
        }
      }
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Error desconocido al auditar el video.';
      console.error(`Falló la auditoría de la solicitud ${solicitud.id}:`, error);
      if (page && platform === 'tiktok') {
        try {
          await page.screenshot({
            path: path.resolve(process.cwd(), 'error-tiktok.png'),
          });
        } catch (screenshotError: unknown) {
          console.error('No se pudo guardar la captura de error de TikTok:', screenshotError);
        }
      }
      try {
        await solicitud.ref.update({
          status: 'ERROR',
          mensajeError: errorMessage,
          errorMessage,
          fechaActualizacion: Timestamp.now(),
        });
      } catch (updateError: unknown) {
        console.error(`No se pudo guardar el error de la solicitud ${solicitud.id}:`, updateError);
      }
    } finally {
      if (page) {
        try {
          await page.close();
        } catch (error: unknown) {
          console.error(`No se pudo cerrar la página de la solicitud ${solicitud.id}:`, error);
        }
      }
      if (ownedContext) {
        try {
          await ownedContext.close();
        } catch (error: unknown) {
          console.error(`No se pudo cerrar el contexto de la solicitud ${solicitud.id}:`, error);
        }
        ownedContext = undefined;
      }
      if (ownedBrowser) {
        try {
          await ownedBrowser.close();
        } catch (error: unknown) {
          console.error(`No se pudo cerrar el navegador de la solicitud ${solicitud.id}:`, error);
        }
        ownedBrowser = undefined;
      }
    }
  }
}
// Función de Seguridad Avanzada: Emula pausas humanas totalmente aleatorias entre 5 y 15 segundos
const esperarTiempoHumanoAleatorio = () => {
  const tiempoMinimo = 5000;  // 5 segundos
  const tiempoMaximo = 15000; // 15 segundos
  const tiempoAlAzar = Math.floor(Math.random() * (tiempoMaximo - tiempoMinimo + 1)) + tiempoMinimo;
  console.log(`[Seguridad Bot] Simulando pausa humana por ${tiempoAlAzar / 1000} segundos...`);
  return new Promise(resolve => setTimeout(resolve, tiempoAlAzar));
};


async function procesarPrecios(
  getContext: () => Promise<BrowserContext>,
  immediateRequestId?: string,
): Promise<void> {
  let solicitudesVencidas: DocumentSnapshot[];
  if (immediateRequestId) {
    const snapshot = await db.collection('solicitudes_precios').doc(immediateRequestId).get();
    solicitudesVencidas = snapshot.exists ? [snapshot] : [];
  } else {
    console.log('Buscando solicitudes activas de monitoreo cuyo próximo chequeo ya venció...');
    await esperarTiempoHumanoAleatorio();

    const solicitudesSnapshot = await db
      .collection('solicitudes_precios')
      .where('status', 'in', ['pendiente', 'activo', 'PROCESANDO'])
      .get();
    const ahora = new Date();
    solicitudesVencidas = solicitudesSnapshot.docs.filter((solicitud) =>
      solicitud.data()['status'] === 'PROCESANDO'
        ? isPriceProcessingLeaseExpired(solicitud.data()['processingStartedAt'], ahora)
        : isPriceCheckDue(solicitud.data()['proximoChequeo'], ahora),
    );
  }

  if (solicitudesVencidas.length === 0) {
    console.log('No hay solicitudes activas cuyo próximo chequeo haya vencido.');
    return;
  }

  console.log(`Se verificarán ${solicitudesVencidas.length} solicitudes de precios vencidas.`);

  for (const solicitud of solicitudesVencidas) {
    let datosPrecio: DocumentData | null;
    try {
      datosPrecio = await claimPriceRequest(solicitud, Boolean(immediateRequestId));
    } catch (error: unknown) {
      console.error(`No se pudo reclamar la solicitud de precio ${solicitud.id}:`, error);
      continue;
    }
    if (!datosPrecio) {
      continue;
    }

    const urlProducto = datosPrecio['urlVideo'];
    const precioEsperado = datosPrecio['precioEsperado'];
    const plataforma = datosPrecio['tiendaPlataforma'];
    let precioReal: number | null = null;
    let resultadoSemaforo: 'match' | 'changed' | 'error' = 'error';
    let mensajeSemaforo = 'No se pudo extraer el precio de la página.';
    let pagina: Awaited<ReturnType<BrowserContext['newPage']>> | undefined;

    console.log(`Procesando ${solicitud.id}: ${urlProducto} (${plataforma}).`);

    try {
      if (typeof urlProducto !== 'string' || !urlProducto.trim()) {
        throw new Error('La solicitud no contiene una URL de producto válida.');
      }
      if (typeof precioEsperado !== 'number' || !Number.isFinite(precioEsperado)) {
        throw new Error('La solicitud no contiene un precio esperado válido.');
      }

      console.log('[Playwright] Abriendo pestaña para consultar el precio...');
      await validatePublicHttpUrl(urlProducto);
      const resultadoPrecio = await extractECommercePrice(urlProducto, async () => {
        pagina = await (await getContext()).newPage();
        await pagina.setExtraHTTPHeaders(BROWSER_HEADERS);
        return pagina;
      });
      if (!resultadoPrecio.isAvailable || resultadoPrecio.detectedPrice === null) {
        if (resultadoPrecio.blocked) {
          throw new Error('La tienda bloqueó la lectura automática del precio.');
        }
        throw new Error(`No se pudo extraer el precio actual de ${resultadoPrecio.store}.`);
      }

      precioReal = resultadoPrecio.detectedPrice;
      const precioBase =
        typeof datosPrecio['precioReal'] === 'number' &&
        Number.isFinite(datosPrecio['precioReal'])
          ? datosPrecio['precioReal']
          : precioEsperado;
      resultadoSemaforo = precioReal === precioBase ? 'match' : 'changed';
      mensajeSemaforo =
        resultadoSemaforo === 'match'
          ? 'El precio coincide perfectamente con lo esperado.'
          : `Alerta: El precio cambió. Anterior/esperado: ${precioBase}, encontrado: ${precioReal}.`;
      console.log(`[Playwright] Precio encontrado: ${precioReal}.`);
    } catch (error: unknown) {
      mensajeSemaforo =
        error instanceof Error ? error.message : 'Error desconocido al consultar el precio.';
      console.error(`[Playwright] No se pudo procesar ${solicitud.id}:`, error);
      if (pagina) {
        try {
          await pagina.screenshot({
            path: path.resolve(process.cwd(), 'error-amazon.png'),
          });
        } catch (screenshotError: unknown) {
          console.error(
            `[Playwright] No se pudo guardar la captura de error de ${solicitud.id}:`,
            screenshotError,
          );
        }
      }
    } finally {
      if (pagina) {
        try {
          await pagina.close();
        } catch (error: unknown) {
          console.error(`[Playwright] No se pudo cerrar la pestaña de ${solicitud.id}:`, error);
        }
      }
    }

    try {
      const ultimaVerificacion = new Date();
      const proximoChequeo = new Date(
        ultimaVerificacion.getTime() + PRICE_WATCHDOG_INTERVAL_MINUTES * 60_000,
      );
      const userId = datosPrecio['userId'];
      const priceMeasurement =
        precioReal !== null
          ? createPriceMeasurementResult({
              currentPrice: precioReal,
              previousPrice: datosPrecio['precioReal'],
              expectedPrice: precioEsperado,
              history: datosPrecio['historialPrecios'],
              date: ultimaVerificacion,
              store:
                typeof plataforma === 'string' && plataforma.trim()
                  ? plataforma
                  : 'Tienda desconocida',
              userId: typeof userId === 'string' ? userId : '',
              url: urlProducto,
            })
          : null;
      const updateData: Record<string, unknown> = {
        status: 'activo',
        processingStartedAt: FieldValue.delete(),
        resultadoSemaforo,
        mensajeSemaforo,
        ultimaRevision: ultimaVerificacion,
        ultimaVerificacion,
        proximoChequeo,
      };
      if (precioReal !== null) {
        updateData['precioReal'] = precioReal;
      }
      if (priceMeasurement) {
        Object.assign(updateData, priceMeasurement.state);
      }
      await solicitud.ref.update(updateData);
      console.log(
        `[Firebase] Solicitud ${solicitud.id} actualizada con resultado ${resultadoSemaforo}. ` +
          `Próximo chequeo: ${proximoChequeo.toISOString()}.`,
      );
      if (priceMeasurement?.alert) {
        await dispatchPriceChangeAlert(priceMeasurement.alert, (userId, title, message, options) =>
          NotificationService.sendAlert(userId, title, message, options),
        );
      } else if (precioReal !== null && (typeof userId !== 'string' || !userId.trim())) {
        console.warn(
          `No se envió la alerta para la solicitud ${solicitud.id}: no tiene userId válido.`,
        );
      }
    } catch (error: unknown) {
      console.error(`[Firebase] No se pudo actualizar la solicitud ${solicitud.id}:`, error);
    }
  }
}

async function ejecutar(): Promise<void> {
  const browser = await chromium.launch({
    headless: process.env.HEADLESS !== 'false',
    args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        '--disable-setuid-sandbox'
    ]
});
const context = await browser.newContext({
    userAgent: BROWSER_USER_AGENT,
    locale: 'es-MX',
    viewport: { width: 1280, height: 720 }
});


  try {
    let nextBrandDealScanAt = 0;
    let nextLinkAuditCheckAt = 0;
    while (true) {
      console.log('Iniciando un nuevo ciclo de revisión...');
      if (Date.now() >= nextLinkAuditCheckAt) {
        try {
          const queued = await enqueueDueLinkAudits(db, LINK_AUDITOR_RECHECK_INTERVAL_MS);
          console.log(`Link Auditor: ${queued} monitor(es) encolados para revisión periódica.`);
          nextLinkAuditCheckAt = Date.now() + Math.min(LINK_AUDITOR_RECHECK_INTERVAL_MS, 60 * 60 * 1000);
        } catch (error: unknown) {
          console.error('Error al programar las revisiones de enlaces:', error);
          nextLinkAuditCheckAt = Date.now() + 60_000;
        }
      }
      try {
        await main(context);
      } catch (error: unknown) {
        console.error('Error durante la auditoría de videos:', error);
      }

      try {
        await procesarPrecios(async () => context);
      } catch (error: unknown) {
        console.error('Error durante el procesamiento de precios:', error);
      }

      if (Date.now() >= nextBrandDealScanAt) {
        try {
          const queuedContracts = await checkDueContracts(db);
          console.log(`Brand Deal Tracker: ${queuedContracts} contrato(s) programado(s).`);
          nextBrandDealScanAt = Date.now() + Math.min(BRAND_DEAL_SCAN_INTERVAL_MS, 60 * 60 * 1000);
        } catch (error: unknown) {
          console.error('Error durante la revisión de contratos vencidos:', error);
          nextBrandDealScanAt = Date.now() + 60_000;
        }
      }

      console.log('Ciclo finalizado. Próxima revisión en 10 segundos...');
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  } finally {
    await browser.close();
  }
}

let immediateBrowserQueue: Promise<void> = Promise.resolve();

async function withImmediateBrowserContext<T>(
  callback: (getContext: () => Promise<BrowserContext>) => Promise<T>,
): Promise<T> {
  let releaseQueue: (() => void) | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let context: BrowserContext | undefined;
  const getContext = async (): Promise<BrowserContext> => {
    if (context) return context;
    const previous = immediateBrowserQueue;
    immediateBrowserQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    await previous;
    browser = await chromium.launch({
      headless: process.env.HEADLESS !== 'false',
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    context = await browser.newContext({
      userAgent: BROWSER_USER_AGENT,
      viewport: { width: 1280, height: 720 },
    });
    return context;
  };
  try {
    return await callback(getContext);
  } finally {
    try {
      if (context) await context.close();
    } finally {
      try {
        if (browser) await browser.close();
      } finally {
        releaseQueue?.();
      }
    }
  }
}

async function waitForTerminalRequest(
  reference: FirebaseFirestore.DocumentReference,
  terminalStatuses: string[],
  timeoutMs = 90_000,
): Promise<DocumentData> {
  const deadline = Date.now() + timeoutMs;
  let snapshot = await reference.get();
  while (
    snapshot.exists &&
    !terminalStatuses.includes(String(snapshot.data()?.['status'])) &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    snapshot = await reference.get();
  }
  return snapshot.data() ?? {};
}

export async function processAuditImmediately(input: {
  userId: string;
  url: string;
  platform: VideoPlatform;
}): Promise<{
  id: string;
  status: string;
  mensajeError?: string;
}> {
  const request = await db.collection('monitores').add({
    userId: input.userId,
    url: input.url,
    plataforma: input.platform,
    status: 'PENDIENTE',
    tipo: 'linkAuditor',
    ultimaVerificacion: Timestamp.now(),
    proximoChequeo: Timestamp.now(),
  });

  try {
    await main(undefined, { monitorId: request.id, userId: input.userId });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Error desconocido al auditar el video.';
    console.error(`No se pudo completar inmediatamente la auditoría ${request.id}:`, error);
    await request.update({
      status: 'ERROR',
      mensajeError: message,
      errorMessage: message,
      fechaActualizacion: Timestamp.now(),
    });
  }

  const data = await waitForTerminalRequest(request, ['PROCESADO', 'ERROR']);
  const status = typeof data['status'] === 'string' ? data['status'] : 'ERROR';
  if (status !== 'PROCESADO' && status !== 'ERROR') {
    const message = 'La auditoría excedió el tiempo máximo de procesamiento.';
    await request.update({
      status: 'ERROR',
      mensajeError: message,
      errorMessage: message,
      fechaActualizacion: Timestamp.now(),
    });
    return { id: request.id, status: 'ERROR', mensajeError: message };
  }
  return {
    id: request.id,
    status,
    ...(typeof data['mensajeError'] === 'string'
      ? { mensajeError: data['mensajeError'] }
      : {}),
  };
}

export async function processQueuedContractReview(monitorId: string, userId: string): Promise<void> {
  await withImmediateBrowserContext(async (getContext) => {
    await main(await getContext(), { monitorId, userId });
  });
}

export async function processPriceImmediately(input: {
  userId: string;
  url: string;
  expectedPrice: number;
  store: string;
}): Promise<{
  id: string;
  status: string;
  resultadoSemaforo?: string;
  mensajeSemaforo?: string;
  precioReal?: number | null;
}> {
  const request = await db.collection('solicitudes_precios').add({
    userId: input.userId,
    urlVideo: input.url,
    precioEsperado: input.expectedPrice,
    tiendaPlataforma: input.store,
    fecha: Timestamp.now(),
    status: 'pendiente',
  });

  try {
    await withImmediateBrowserContext((getContext) => procesarPrecios(getContext, request.id));
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Error desconocido al consultar el precio.';
    console.error(`No se pudo completar el primer escaneo de precio ${request.id}:`, error);
    await request.update({
      status: 'activo',
      processingStartedAt: FieldValue.delete(),
      resultadoSemaforo: 'error',
      mensajeSemaforo: message,
      ultimaRevision: Timestamp.now(),
      ultimaVerificacion: Timestamp.now(),
      proximoChequeo: Timestamp.fromMillis(
        Date.now() + PRICE_WATCHDOG_INTERVAL_MINUTES * 60_000,
      ),
    });
  }

  const data = await waitForTerminalRequest(request, ['activo'], 90_000);
  const status = typeof data['status'] === 'string' ? data['status'] : 'error';
  if (status !== 'activo') {
    const message = 'El primer escaneo de precio excedió el tiempo máximo de procesamiento.';
    const now = Timestamp.now();
    await request.update({
      status: 'activo',
      processingStartedAt: FieldValue.delete(),
      resultadoSemaforo: 'error',
      mensajeSemaforo: message,
      ultimaRevision: now,
      ultimaVerificacion: now,
      proximoChequeo: Timestamp.fromMillis(
        Date.now() + PRICE_WATCHDOG_INTERVAL_MINUTES * 60_000,
      ),
    });
    return {
      id: request.id,
      status: 'activo',
      resultadoSemaforo: 'error',
      mensajeSemaforo: message,
    };
  }
  return {
    id: request.id,
    status,
    ...(typeof data['resultadoSemaforo'] === 'string'
      ? { resultadoSemaforo: data['resultadoSemaforo'] }
      : {}),
    ...(typeof data['mensajeSemaforo'] === 'string'
      ? { mensajeSemaforo: data['mensajeSemaforo'] }
      : {}),
    ...(typeof data['precioReal'] === 'number' || data['precioReal'] === null
      ? { precioReal: data['precioReal'] as number | null }
      : {}),
  };
}

if (require.main === module) {
  ejecutar().catch((error: unknown) => {
    console.error('Error al ejecutar la auditoría y procesar los precios:', error);
    process.exitCode = 1;
  });
}
