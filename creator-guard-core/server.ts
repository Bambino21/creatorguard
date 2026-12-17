import dotenv from 'dotenv';

dotenv.config();

import express from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { StripePaymentService } from './services/stripe-payment-service';
import { VidooCors } from './cors-middleware';
import { getFirebaseAdminConfiguration } from './firebase-admin-config';
import { createDisclosureRouter } from './disclosure-routes';
import { createImmediateProcessingRouter } from './immediate-processing-routes';
import { createPdfReportRouter } from './pdf-report-routes';
import { createStripeRouter, createStripeWebhookRouter } from './stripe-routes';
import { processAuditImmediately, processPriceImmediately, processQueuedContractReview } from './auditor';
import { queueContractReview } from './brand-deal-tracker';
import { createContractReviewRouter } from './contract-review-routes';
import { PLAN_LIMITS, resolvePlan } from './plan-policy';
import { processInBatches } from './bounded-batch';
import { fetchYouTubeChannelVideosPage, fetchYouTubeDescriptionsBatch } from './youtube-data-api';
import { buildInnerTubePlayerBody, extractChannelVideoIds, extractFeedVideoIds, extractInnerTubeVideoDetails, extractYouTubeChannelId, extractYouTubeDescription, INNERTUBE_HEADERS, INNERTUBE_PLAYER_URL } from './mass-audit-extraction';
import {
  extractHttpLinks,
  extractSocialVideoMetadata,
  mergeOEmbedMetadata,
  getVideoPlatform,
  type VideoPlatform,
} from './video-platform';
import { assessLegalDisclosure } from './disclosures';
import { fetchPublicPage } from './safe-http';
import { getContractReminder } from './contract-reminder-schedule';
import { sendNotificationEmail } from './services/email-notification-service';
import { parsePublicHttpUrl } from './url-validation';
import { generateContractProof } from './services/pdf-report-generator';

const adminApp =
  getApps().find((app) => app.name === 'VidooApi') ??
  initializeApp(getFirebaseAdminConfiguration(), 'VidooApi');
const adminAuth = getAuth(adminApp);
const firestore = getFirestore(adminApp);
StripePaymentService.configureFirestore(firestore);

const app = express();
app.disable('x-powered-by');
app.use(VidooCors);
app.use(
  ['/api/stripe/webhook', '/webhook'],
  express.raw({ type: 'application/json', limit: '1mb' }),
);
app.use(express.json({ limit: '2mb' }));

type AuditKind = 'channel' | 'link-in-bio' | 'batch';
type AuditInput = { kind: AuditKind; urls: string[]; automatic: boolean; pageToken?: string };
type LinkResult = { url: string; status: 'ok' | 'roto' | 'agotado' | 'desconocido' };
type AuditItem = {
  url: string;
  title?: string;
  publishedAt?: string;
  status?: 'not_found' | 'protected_active';
  links: LinkResult[];
  legalRisk: boolean | null;
  error: string | null;
};
type AuditReport = { items: AuditItem[]; analyzed: number; healthy: number; broken: number; withoutDisclosure: number; nextPageToken?: string | null; channelId?: string };
const MAX_LINKS_PER_PAGE = 50;
let auditRunning = false;

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseAuditInput(kind: AuditKind, body: unknown): AuditInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Solicitud inválida.');
  const data = body as Record<string, unknown>;
  const raw = kind === 'batch' ? data['urls'] : [data['url']];
  const urls = typeof raw === 'string' ? raw.split(/[\s,]+/) : raw;
  if (!Array.isArray(urls) || urls.length === 0 || urls.length > 150 ||
      urls.some((url) => typeof url !== 'string' || !url.trim() || url.length > 2048)) {
    throw new Error('Proporciona enlaces válidos, hasta un máximo de 150.');
  }
  const normalized = [...new Set(urls.map((url: string) => parsePublicHttpUrl(url.trim()).toString()))];
  if (kind !== 'batch' && normalized.length !== 1) throw new Error('Proporciona un solo enlace.');
  if (kind === 'batch' && normalized.some((url) => !getVideoPlatform(url))) {
    throw new Error('Solo se admiten enlaces de las cinco redes compatibles.');
  }
  if (kind === 'channel') {
    const url = new URL(normalized[0]);
    if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) ||
        !/^\/(?:@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)\/?$/.test(url.pathname)) {
      throw new Error('Proporciona un enlace válido a un canal de YouTube.');
    }
  }
  if (data['automatic'] !== undefined && typeof data['automatic'] !== 'boolean') {
    throw new Error('La opción de vigilancia no es válida.');
  }
  if (data['pageToken'] !== undefined &&
      (typeof data['pageToken'] !== 'string' || !data['pageToken'].trim())) {
    throw new Error('El token de paginación no es válido.');
  }
  return {
    kind,
    urls: normalized,
    automatic: data['automatic'] === true,
    ...(typeof data['pageToken'] === 'string' ? { pageToken: data['pageToken'].trim() } : {}),
  };
}

async function checkedPage(url: string): Promise<string> {
  const response = await fetchPublicPage(url);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`El sitio respondió con HTTP ${response.status}.`);
  }
  return response.body.toString('utf8');
}

async function checkLink(url: string): Promise<LinkResult> {
  try {
    const response = await fetchPublicPage(url, { maxBytes: 25 * 1024 * 1024 });
    if (response.status === 404 || response.status === 410) return { url, status: 'roto' };
    if (response.status < 200 || response.status >= 300) return { url, status: 'desconocido' };
    const html = response.body.toString('utf8');
    const text = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' ');
    const out = /schema\.org\/OutOfStock|["'](?:availability|stockstatus)["']\s*:\s*["'][^"']*(?:outofstock|out_of_stock|soldout)/i.test(html) ||
      /\b(?:agotad[oa]s?|sin stock|out of stock|currently unavailable)\b/i.test(text);
    return { url, status: out ? 'agotado' : 'ok' };
  } catch (error: unknown) {
    console.warn('No se pudo verificar un enlace:', error);
    return { url, status: 'desconocido' };
  }
}

async function inspectLinks(urls: string[]): Promise<LinkResult[]> {
  if (urls.length > MAX_LINKS_PER_PAGE) throw new Error('La página contiene demasiados enlaces para revisarlos de forma segura.');
  const results: LinkResult[] = [];
  for (const url of urls) results.push(await checkLink(url));
  return results;
}

function extractHtmlTitle(html: string): string {
  const raw = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1] ??
    /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
  return raw.replace(/&amp;/g, '&').replace(/&quot;|&#39;/g, "'").replace(/\s+-\s+YouTube\s*$/i, '').trim().slice(0, 200);
}

async function fetchYouTubeDescription(
  url: string,
  preloaded?: Map<string, { title: string; description: string }>,
): Promise<{ title: string; description: string }> {
  const videoId = getYouTubeVideoId(url);
  const official = videoId ? preloaded?.get(videoId) : undefined;
  if (official) return official;
  if (videoId) {
    try {
      const response = await fetchPublicPage(INNERTUBE_PLAYER_URL, {
        method: 'POST',
        body: buildInnerTubePlayerBody(videoId),
        headers: INNERTUBE_HEADERS,
      });
      if (response.status >= 200 && response.status < 300) {
        return extractInnerTubeVideoDetails(response.body.toString('utf8'));
      }
    } catch (error: unknown) {
      console.warn('InnerTube no respondió; se usará el HTML del video:', error);
    }
  }
  const html = await checkedPage(url);
  return { title: extractHtmlTitle(html), description: extractYouTubeDescription(html) };
}

async function fetchSocialVideoMetadata(
  url: string,
  platform: Exclude<VideoPlatform, 'youtube'>,
): Promise<{ title: string; description: string | null; status?: 'not_found' | 'protected_active' }> {
  const browserHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8',
  };
  let htmlResponse: Awaited<ReturnType<typeof fetchPublicPage>>;
  try {
    htmlResponse = await fetchPublicPage(url, { headers: browserHeaders, timeoutMs: 12_000 });
  } catch (error: unknown) {
    throw error;
  }
  if (htmlResponse.status === 404 || htmlResponse.status === 410) {
    return { title: '', description: null, status: 'not_found' };
  }
  if (htmlResponse.status !== 200) {
    if ([403, 429].includes(htmlResponse.status)) {
      const scraperKey = process.env['SCRAPER_API_KEY']?.trim();
      if (scraperKey) {
        try {
          const proxyUrl = `https://api.scraperapi.com/?api_key=${encodeURIComponent(scraperKey)}&url=${encodeURIComponent(url)}&country_code=mx`;
          const proxyResponse = await fetchPublicPage(proxyUrl, {
            headers: browserHeaders,
            timeoutMs: 60_000,
          });
          if (proxyResponse.status === 404 || proxyResponse.status === 410) {
            return { title: '', description: null, status: 'not_found' };
          }
          if (proxyResponse.status >= 200 && proxyResponse.status < 300) {
            htmlResponse = proxyResponse;
          }
        } catch (proxyError: unknown) {
          console.warn(`SCRAPER_API_KEY no pudo leer ${platform}:`, proxyError);
        }
      }
    }
    if (htmlResponse.status < 200 || htmlResponse.status >= 300) {
      throw new Error(`La plataforma respondió con HTTP ${htmlResponse.status}.`);
    }
  }
  let metadata = extractSocialVideoMetadata(htmlResponse.body.toString('utf8'), platform);

  const hostname = new URL(url).hostname.toLowerCase();
  let oEmbedUrl: URL | null = null;
  if (platform === 'tiktok') {
    oEmbedUrl = new URL('https://www.tiktok.com/oembed');
  } else if (platform === 'instagram') {
    oEmbedUrl = new URL('https://api.instagram.com/oembed');
  } else if (platform === 'facebook') {
    oEmbedUrl = new URL('https://www.facebook.com/plugins/post/oembed.json/');
  } else if (platform === 'snapchat') {
    oEmbedUrl = new URL('https://www.snapchat.com/oembed');
  }
  if (oEmbedUrl && (hostname || platform)) {
    oEmbedUrl.searchParams.set('url', url);
    try {
      const oEmbedResponse = await fetchPublicPage(oEmbedUrl.toString(), {
        headers: { ...browserHeaders, Accept: 'application/json, text/javascript, */*;q=0.01' },
        timeoutMs: 8_000,
      });
      if (oEmbedResponse.status >= 200 && oEmbedResponse.status < 300) {
        metadata = mergeOEmbedMetadata(
          metadata.title,
          metadata.description,
          JSON.parse(oEmbedResponse.body.toString('utf8')),
        );
      }
    } catch (error: unknown) {
      console.warn(`El oEmbed público de ${platform} no respondió; se conserva la lectura del HTML.`, error);
    }
  }
  if (!metadata.description?.trim()) {
    return {
      ...metadata,
      description: null,
      status: 'protected_active',
    };
  }
  return metadata;
}

function getYouTubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const id = parsed.hostname === 'youtu.be'
      ? parsed.pathname.slice(1)
      : parsed.pathname === '/watch' ? parsed.searchParams.get('v')
        : /^\/(?:shorts|embed|live)\/([\w-]{11})/.exec(parsed.pathname)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

async function scanVideo(url: string, preloaded?: Map<string, { title: string; description: string }>): Promise<AuditItem> {
  try {
    const platform = getVideoPlatform(url);
    if (!platform) throw new Error('Red social no compatible.');
    let title = '';
    let description: string | null;
    if (platform === 'youtube') {
      ({ title, description } = await fetchYouTubeDescription(url, preloaded));
    } else {
      const social = await fetchSocialVideoMetadata(url, platform);
      title = social.title;
      description = social.description;
      if (social.status) {
        return {
          url,
          ...(title ? { title } : {}),
          status: social.status,
          links: [],
          legalRisk: null,
          error: social.status === 'not_found'
            ? 'Video o publicación eliminada (404)'
            : 'Enlace de publicación activo · La red social oculta la descripción sin sesión',
        };
      }
    }
    if (description === null) throw new Error('No se encontró la descripción del video.');
    const links = extractHttpLinks(description);
    return {
      url, ...(title ? { title } : {}), links: await inspectLinks(links),
      legalRisk: assessLegalDisclosure(description, links).legalRisk, error: null,
    };
  } catch (error: unknown) {
    console.warn('No se pudo revisar un video:', error);
    return { url, links: [], legalRisk: null, error: 'No se pudo revisar este video.' };
  }
}

function isMassAuditReportData(value: unknown): value is AuditReport {
  if (!value || typeof value !== 'object') return false;
  const report = value as Record<string, unknown>;
  return Array.isArray(report['items']) &&
    report['items'].every((item) => item && typeof item === 'object' &&
      typeof (item as Record<string, unknown>)['url'] === 'string');
}

function mergeAuditItems(previous: AuditItem[], current: AuditItem[]): AuditItem[] {
  const merged = new Map<string, AuditItem>();
  for (const item of [...previous, ...current]) merged.set(item.url, item);
  return [...merged.values()];
}

function summarizeAuditItems(items: AuditItem[]): AuditReport {
  return {
    items,
    analyzed: items.filter((item) => item.error === null).length,
    healthy: items.flatMap((item) => item.links).filter((link) => link.status === 'ok').length,
    broken: items.flatMap((item) => item.links).filter((link) => link.status === 'roto' || link.status === 'agotado').length,
    withoutDisclosure: items.filter((item) => item.legalRisk === true).length,
  };
}

async function scanSource(
  input: AuditInput,
  maxItems: number,
  auditedVideoIds: string[] = [],
): Promise<AuditReport> {
  let items: AuditItem[];
  if (input.kind === 'link-in-bio') {
    const html = await checkedPage(input.urls[0]);
    const base = input.urls[0];
    const links = new Set<string>();
    for (const match of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const href = (match[1] ?? match[2] ?? match[3] ?? '').replace(/&amp;/gi, '&');
      try {
        const url = parsePublicHttpUrl(new URL(href, base).toString());
        if (url.toString() !== base) links.add(url.toString());
      } catch {
        continue;
      }
    }
    if (!links.size) throw new Error('No se encontraron enlaces públicos en esa página.');
    if (links.size > maxItems) throw new Error(`Tu plan permite revisar hasta ${maxItems} enlaces.`);
    const checked = await processInBatches([...links], checkLink);
    items = checked.map((link) => ({ url: link.url, links: [link], legalRisk: null, error: null }));
  } else {
    let urls = input.urls;
    if (input.kind === 'channel') {
      const channelUrl = new URL(input.urls[0]);
      const directId = /^\/channel\/(UC[\w-]{22})\/?$/.exec(channelUrl.pathname)?.[1];
      const id = directId ?? extractYouTubeChannelId(await checkedPage(input.urls[0]));
      if (!id) throw new Error('No se pudo identificar el canal de YouTube.');
      const apiKey = process.env['YOUTUBE_API_KEY']?.trim();
      if (apiKey) {
        const page = await fetchYouTubeChannelVideosPage(id, apiKey, input.pageToken);
        const audited = new Set(auditedVideoIds);
        const remaining = Math.max(0, maxItems - audited.size);
        const ids = page.videos
          .map((video) => video.id)
          .filter((videoId) => !audited.has(videoId))
          .slice(0, remaining);
        if (!ids.length) {
          return {
            items: [],
            analyzed: 0,
            healthy: 0,
            broken: 0,
            withoutDisclosure: 0,
            nextPageToken: remaining > 0 ? page.nextPageToken : null,
            channelId: page.channelId,
          };
        }
        urls = ids.map((videoId) => `https://www.youtube.com/watch?v=${videoId}`);
        const preloaded = await fetchYouTubeDescriptionsBatch(ids, apiKey);
        items = await processInBatches(urls, (url) => scanVideo(url, preloaded));
        const publicationDates = new Map(
          page.videos.flatMap((video) =>
            video.publishedAt ? [[video.id, video.publishedAt] as const] : []),
        );
        items = items.map((item) => {
          const videoId = getYouTubeVideoId(item.url);
          const publishedAt = videoId ? publicationDates.get(videoId) : undefined;
          return publishedAt ? { ...item, publishedAt } : item;
        });
        const report = summarizeAuditItems(items);
        return {
          ...report,
          nextPageToken: remaining > 0 ? page.nextPageToken : null,
          channelId: page.channelId,
        };
      }
      const feed = await checkedPage(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`);
      const channelPage = await checkedPage(`https://www.youtube.com/channel/${id}/videos`);
      const ids = [...new Set([
        ...extractFeedVideoIds(feed),
        ...extractChannelVideoIds(channelPage),
      ])].filter((videoId) => !auditedVideoIds.includes(videoId)).slice(0, Math.max(0, maxItems - auditedVideoIds.length));
      if (!ids.length) throw new Error('No se encontraron videos públicos nuevos en el canal.');
      urls = ids.map((videoId) => `https://www.youtube.com/watch?v=${videoId}`);
    }
    if (urls.length > maxItems) {
      if (input.kind === 'channel') urls = urls.slice(0, maxItems);
      else throw new Error(`Tu plan permite revisar hasta ${maxItems} videos.`);
    }
    const apiKey = process.env['YOUTUBE_API_KEY']?.trim();
    const youtubeIds = urls.flatMap((url) => getYouTubeVideoId(url) ?? []);
    const preloaded = apiKey && youtubeIds.length
      ? await fetchYouTubeDescriptionsBatch(youtubeIds, apiKey)
      : undefined;
    items = await processInBatches(urls, (url) => scanVideo(url, preloaded));
  }
  const report: AuditReport = {
    items,
    analyzed: items.filter((item) => item.error === null).length,
    healthy: items.flatMap((item) => item.links).filter((link) => link.status === 'ok').length,
    broken: items.flatMap((item) => item.links).filter((link) => link.status === 'roto' || link.status === 'agotado').length,
    withoutDisclosure: items.filter((item) => item.legalRisk === true).length,
  };
  if (Buffer.byteLength(JSON.stringify(report)) > 700_000) throw new Error('El reporte es demasiado grande para guardarlo.');
  return report;
}

for (const kind of ['channel', 'link-in-bio', 'batch'] as const) {
  app.post(`/api/audit/${kind}`, async (req, res) => {
    const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) { res.status(401).json({ error: 'Inicia sesión para revisar tus enlaces.' }); return; }
    let identity;
    try { identity = await adminAuth.verifyIdToken(token); }
    catch { res.status(401).json({ error: 'La sesión no es válida.' }); return; }
    let input: AuditInput;
    try { input = parseAuditInput(kind, req.body); }
    catch (error: unknown) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Solicitud inválida.' }); return;
    }
    if (auditRunning) { res.status(429).json({ error: 'Hay una revisión en curso; intenta de nuevo.' }); return; }
    auditRunning = true;
    try {
      const userRef = firestore.collection('users').doc(identity.uid);
      const profile = await userRef.get();
      const plan = resolvePlan(profile.data() ?? null, { email: identity.email, emailVerified: identity.email_verified });
      const limits = PLAN_LIMITS[plan];
      if (input.automatic && !limits.automaticMonitoring) {
        res.status(403).json({ error: 'Tu plan no incluye vigilancia automática.' }); return;
      }
      const maxItems = input.kind === 'channel'
        ? (plan === 'free' ? 50 : limits.monitoredVideos)
        : (plan === 'free' ? limits.videosPerReview : limits.monitoredVideos);
      if (input.kind === 'batch' && input.urls.length > maxItems) {
        res.status(403).json({ error: `Tu plan permite revisar hasta ${maxItems} videos.` }); return;
      }
      const sourceId = input.automatic ? hash(JSON.stringify([kind, input.urls])) : `manual-${kind}`;
      const sourceRef = userRef.collection('monitored_sources').doc(sourceId);
      const existingSource = await sourceRef.get();
      const existingData = existingSource.exists ? existingSource.data() ?? {} : {};
      const existingAuditedVideoIds = Array.isArray(existingData['auditedVideoIds'])
        ? existingData['auditedVideoIds'].filter((id): id is string => typeof id === 'string')
        : [];
      const auditedMonth = typeof existingData['auditedMonth'] === 'string'
        ? existingData['auditedMonth']
        : '';
      const currentMonth = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Mexico_City',
        year: 'numeric',
        month: '2-digit',
      }).format(new Date()).slice(0, 7);
      const monthAuditedIds = auditedMonth === currentMonth ? existingAuditedVideoIds : [];
      const report = await scanSource(input, maxItems, monthAuditedIds);
      const newAuditedVideoIds = kind === 'channel'
        ? report.items.flatMap((item) => {
            const videoId = getYouTubeVideoId(item.url);
            return videoId ? [videoId] : [];
          })
        : [];
      const auditedVideoIds = [...new Set([...monthAuditedIds, ...newAuditedVideoIds])]
        .slice(0, maxItems);
      const remainingLimit = kind === 'channel' ? Math.max(0, maxItems - auditedVideoIds.length) : maxItems;
      const nextPageToken = kind === 'channel' && remainingLimit > 0
        ? report.nextPageToken ?? null
        : null;
      const accumulatedItems = kind === 'channel' && isMassAuditReportData(existingData['report'])
        ? mergeAuditItems(existingData['report'].items, report.items)
        : report.items;
      const accumulatedReport: AuditReport = {
        ...report,
        items: accumulatedItems,
        analyzed: accumulatedItems.filter((item) => item.error === null).length,
        healthy: accumulatedItems.flatMap((item) => item.links).filter((link) => link.status === 'ok').length,
        broken: accumulatedItems.flatMap((item) => item.links).filter((link) => link.status === 'roto' || link.status === 'agotado').length,
        withoutDisclosure: accumulatedItems.filter((item) => item.legalRisk === true).length,
        nextPageToken,
      };
      await firestore.runTransaction(async (transaction) => {
        const currentProfile = await transaction.get(userRef);
        const currentPlan = resolvePlan(currentProfile.data() ?? null, { email: identity.email, emailVerified: identity.email_verified });
        const currentLimits = PLAN_LIMITS[currentPlan];
        const currentMax = currentPlan === 'free' ? currentLimits.videosPerReview : currentLimits.monitoredVideos;
        if (accumulatedReport.items.length > currentMax || (input.automatic && !currentLimits.automaticMonitoring)) {
          throw new Error('El plan cambió durante la revisión; vuelve a intentarlo.');
        }
        if (input.automatic) {
          const sources = await transaction.get(userRef.collection('monitored_sources').where('automatic', '==', true));
          const others = sources.docs.filter((doc) => doc.id !== sourceId);
          const used = others.reduce((sum, doc) => sum + (typeof doc.get('itemCount') === 'number' ? doc.get('itemCount') : currentLimits.monitoredVideos + 1), 0);
          if (others.length >= currentLimits.monitoredSources || used + report.items.length > currentLimits.monitoredVideos) {
            throw new Error('La vigilancia supera el límite de fuentes o enlaces de tu plan.');
          }
        }
        transaction.set(sourceRef, {
          ...input,
          itemCount: accumulatedReport.items.length,
          report: accumulatedReport,
          nextPageToken,
          auditedVideoIds,
          auditedMonth: currentMonth,
          channelId: report.channelId ?? null,
          updatedAt: Timestamp.now(),
          nextScanAt: Timestamp.fromMillis(Date.now() + 7 * 86400_000),
        });
      });
      res.status(200).json({ sourceId, report: accumulatedReport, nextPageToken, auditedVideoIds });
    } catch (error: unknown) {
      console.error('No se pudo completar la revisión:', error);
      res.status(422).json({ error: error instanceof Error ? error.message : 'No se pudo completar la revisión.' });
    } finally { auditRunning = false; }
  });
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function calendarKey(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

const cronLease = firestore.collection('_cron_leases').doc('mass-audits');

async function assertCronLease(transaction: FirebaseFirestore.Transaction, owner: string): Promise<void> {
  const lease = await transaction.get(cronLease);
  const expiresAt = dateValue(lease.get('expiresAt'));
  if (lease.get('owner') !== owner || !expiresAt || expiresAt.getTime() <= Date.now()) {
    throw new Error('El proceso programado perdió su bloqueo.');
  }
}

async function createAlert(userId: string, id: string, message: string, now: Date, owner: string): Promise<void> {
  const userRef = firestore.collection('users').doc(userId);
  const ref = userRef.collection('alerts').doc(id);
  const dedupeRef = userRef.collection('notification_dedupe').doc(id);
  await firestore.runTransaction(async (transaction) => {
    const [existingAlert, dedupe] = await Promise.all([
      transaction.get(ref), transaction.get(dedupeRef), assertCronLease(transaction, owner),
    ]);
    if (existingAlert.exists || dedupe.exists) return;
    transaction.create(ref, {
      userId, mensaje: message, leida: false, createdAt: Timestamp.fromDate(now), emailStatus: 'pending',
    });
    transaction.create(dedupeRef, { createdAt: Timestamp.fromDate(now) });
  });
}

async function runContractReminders(now: Date, owner: string): Promise<{ count: number; errors: number }> {
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  let count = 0;
  let errors = 0;
  for (;;) {
    let query = firestore.collectionGroup('contracts').orderBy(FieldPath.documentId()).limit(100);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    for (const doc of page.docs) {
      try {
      const data = doc.data();
      const path = doc.ref.path.split('/');
      const userId = path.length === 4 && path[0] === 'users' ? path[1] :
        path.length === 2 && typeof data['userId'] === 'string' ? data['userId'] : null;
      const endDate = dateValue(data['expirationDate']) ?? dateValue(data['endDate']);
      const status = data['status'];
      if (!userId || !endDate || !['active', 'pending', 'expired', 'completed'].includes(status)) {
        console.warn(`Contrato omitido por datos inválidos: ${doc.ref.path}`);
        errors += 1;
        continue;
      }
      const reminder = getContractReminder(endDate, now, status);
      if (!reminder) continue;
      const brand = typeof data['brandName'] === 'string' && data['brandName'].trim()
        ? data['brandName'].trim() : 'la marca';
      const message = reminder === 'three_days'
        ? `Tu contrato con ${brand} vence en 3 días.`
        : reminder === 'due_today'
          ? `Hoy venció tu contrato con ${brand}. Entra a quitar el enlace para no regalar publicidad.`
          : `Tu contrato con ${brand} ya venció. Recuerda quitar el enlace de tu video.`;
      await createAlert(userId, `contract-${hash(`${doc.id}/${reminder}/${calendarKey(now)}`)}`, message, now, owner);
      count += 1;
      } catch (error: unknown) {
        errors += 1;
        console.error(`Falló el recordatorio del contrato ${doc.ref.path}:`, error);
      }
    }
    if (page.size < 100) break;
    last = page.docs[page.docs.length - 1];
  }
  return { count, errors };
}

function issueKeys(report: AuditReport): Set<string> {
  const result = new Set<string>();
  for (const item of report.items) {
    if (item.legalRisk) result.add(`legal:${item.url}`);
    for (const link of item.links) {
      if (link.status === 'roto' || link.status === 'agotado') result.add(`link:${link.url}`);
    }
  }
  return result;
}

async function runWeeklySources(now: Date, owner: string): Promise<{ count: number; errors: number }> {
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  let count = 0;
  let errors = 0;
  for (;;) {
    let query = firestore.collectionGroup('monitored_sources').orderBy(FieldPath.documentId()).limit(50);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    for (const doc of page.docs) {
      try {
      const path = doc.ref.path.split('/');
      if (path.length !== 4 || path[0] !== 'users') continue;
      const data = doc.data();
      if (data['automatic'] !== true) continue;
      const next = dateValue(data['nextScanAt']);
      if (next && next > now) continue;
      const userId = path[1];
      const user = await adminAuth.getUser(userId);
      const userRef = firestore.collection('users').doc(userId);
      const profile = await userRef.get();
      const plan = resolvePlan(profile.data() ?? null, { email: user.email ?? undefined, emailVerified: user.emailVerified });
      const limits = PLAN_LIMITS[plan];
      if (!limits.automaticMonitoring) continue;
      const kind = data['kind'];
      if (kind !== 'channel' && kind !== 'link-in-bio' && kind !== 'batch') throw new Error('Tipo de fuente guardada inválido.');
      const input = parseAuditInput(kind, { ...(kind === 'batch' ? { urls: data['urls'] } : { url: data['urls']?.[0] }), automatic: true });
      const existingAuditedIds = Array.isArray(data['auditedVideoIds'])
        ? data['auditedVideoIds'].filter((id): id is string => typeof id === 'string')
        : [];
      const report = await scanSource(input, limits.monitoredVideos, existingAuditedIds);
      if (report.items.some((item) => item.error || item.links.some((link) => link.status === 'desconocido'))) {
        throw new Error(`La revisión de la fuente ${doc.id} quedó incompleta.`);
      }
      const previous = data['report'] as AuditReport | undefined;
      const previousIssues = previous && Array.isArray(previous.items) ? issueKeys(previous) : new Set<string>();
      const newIssues = [...issueKeys(report)].filter((issue) => !previousIssues.has(issue));
      const alertRef = userRef.collection('alerts').doc(`source-${hash(`${doc.id}/${doc.updateTime.toMillis()}`)}`);
      await firestore.runTransaction(async (transaction) => {
        const [current, currentProfile, sources] = await Promise.all([
          transaction.get(doc.ref),
          transaction.get(userRef),
          transaction.get(userRef.collection('monitored_sources').where('automatic', '==', true)),
          assertCronLease(transaction, owner),
        ]);
        if (!current.exists || !current.updateTime?.isEqual(doc.updateTime)) return;
        const currentPlan = resolvePlan(currentProfile.data() ?? null, { email: user.email ?? undefined, emailVerified: user.emailVerified });
        const currentLimits = PLAN_LIMITS[currentPlan];
        const others = sources.docs.filter((source) => source.id !== doc.id);
        const used = others.reduce((sum, source) => sum + (typeof source.get('itemCount') === 'number' ? source.get('itemCount') : currentLimits.monitoredVideos + 1), 0);
        if (!currentLimits.automaticMonitoring || sources.size > currentLimits.monitoredSources ||
            used + report.items.length > currentLimits.monitoredVideos) {
          throw new Error(`La fuente ${doc.id} supera los límites actuales del plan.`);
        }
        transaction.update(doc.ref, {
          report, itemCount: report.items.length, updatedAt: Timestamp.fromDate(now),
          nextScanAt: Timestamp.fromMillis(now.getTime() + 7 * 86400_000),
          auditedVideoIds: [...new Set([
            ...existingAuditedIds,
            ...report.items.flatMap((item) => {
              const videoId = getYouTubeVideoId(item.url);
              return videoId ? [videoId] : [];
            }),
          ])].slice(0, limits.monitoredVideos),
        });
        if (newIssues.length) transaction.create(alertRef, {
          userId, mensaje: `Encontramos ${newIssues.length} enlace(s) o aviso(s) que necesitan tu atención.`,
          leida: false, createdAt: Timestamp.fromDate(now), emailStatus: 'pending',
        });
      });
      count += 1;
      } catch (error: unknown) {
        errors += 1;
        console.error(`Falló la revisión semanal de ${doc.ref.path}:`, error);
      }
    }
    if (page.size < 50) break;
    last = page.docs[page.docs.length - 1];
  }
  return { count, errors };
}

async function sendPendingEmails(owner: string): Promise<{ sent: number; pending: number; errors: number }> {
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  let sent = 0;
  let pending = 0;
  let errors = 0;
  for (;;) {
    let query = firestore.collectionGroup('alerts').orderBy(FieldPath.documentId()).limit(50);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    for (const alert of page.docs) {
      if (alert.get('emailStatus') !== 'pending') continue;
      try {
      const path = alert.ref.path.split('/');
      if (path.length !== 4 || path[0] !== 'users') continue;
      const user = await adminAuth.getUser(path[1]);
      if (!user.email || !user.emailVerified) {
        console.warn(`No se puede enviar correo a ${path[1]}: falta un correo verificado.`);
        pending += 1;
        continue;
      }
      const profile = await firestore.collection('users').doc(path[1]).get();
      if (!PLAN_LIMITS[resolvePlan(profile.data() ?? null, { email: user.email, emailVerified: user.emailVerified })].automaticMonitoring) {
        pending += 1;
        continue;
      }
      const message = alert.get('mensaje');
      if (typeof message !== 'string' || !message.trim()) throw new Error(`La alerta ${alert.id} no tiene mensaje.`);
      await firestore.runTransaction((transaction) => assertCronLease(transaction, owner));
      const result = await sendNotificationEmail({
        to: user.email, subject: 'Un aviso de Vidoo', text: message,
        idempotencyKey: `alert/${hash(alert.ref.path)}`,
      });
      if (result === 'sent') {
        await alert.ref.update({ emailStatus: 'sent', emailSentAt: FieldValue.serverTimestamp() });
        sent += 1;
      } else {
        pending += 1;
      }
      } catch (error: unknown) {
        errors += 1;
        console.error(`Falló el envío de la alerta ${alert.ref.path}:`, error);
      }
    }
    if (page.size < 50) break;
    last = page.docs[page.docs.length - 1];
  }
  return { sent, pending, errors };
}

app.post('/api/cron/run', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) {
    console.error('CRON_SECRET debe tener al menos 32 caracteres.');
    res.status(503).json({ error: 'El servicio programado no está configurado.' }); return;
  }
  const supplied = Buffer.from(req.get('x-cron-secret') ?? '');
  const expected = Buffer.from(secret);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    res.status(401).json({ error: 'No autorizado.' }); return;
  }
  if (auditRunning) { res.status(429).json({ error: 'Hay una revisión en curso.' }); return; }
  auditRunning = true;
  const owner = randomUUID();
  let acquired = false;
  try {
    acquired = await firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(cronLease);
      const expiresAt = dateValue(current.get('expiresAt'));
      if (expiresAt && expiresAt.getTime() > Date.now()) return false;
      transaction.set(cronLease, { owner, expiresAt: Timestamp.fromMillis(Date.now() + 60 * 60_000) });
      return true;
    });
    if (!acquired) {
      auditRunning = false;
      res.status(409).json({ error: 'Ya hay un proceso programado en curso.' });
      return;
    }
  } catch (error: unknown) {
    auditRunning = false;
    console.error('[CRON ERROR] No se pudo iniciar el proceso programado:', error);
    res.status(500).json({ error: 'No se pudo iniciar el proceso programado; vuelve a intentarlo.' });
    return;
  }

  res.status(200).json({
    ok: true,
    status: 'started',
    timestamp: new Date().toISOString(),
  });

  void (async () => {
    let heartbeatError: unknown;
    let heartbeat: Promise<void> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      timer = setInterval(() => {
        if (heartbeat) return;
        heartbeat = firestore.runTransaction(async (transaction) => {
          await assertCronLease(transaction, owner);
          transaction.update(cronLease, { expiresAt: Timestamp.fromMillis(Date.now() + 60 * 60_000) });
        }).catch((error: unknown) => {
          heartbeatError = error;
          console.error('No se pudo renovar el bloqueo del proceso programado:', error);
        }).finally(() => { heartbeat = undefined; });
      }, 60_000);
      timer.unref();
      const now = new Date();
      await runContractReminders(now, owner);
      await runWeeklySources(now, owner);
      await sendPendingEmails(owner);
      if (heartbeat) await heartbeat;
      if (heartbeatError) throw heartbeatError;
    } catch (err: unknown) {
      console.error('[CRON ERROR]', err);
    } finally {
      if (timer) clearInterval(timer);
      if (heartbeat) await heartbeat;
      try {
        await firestore.runTransaction(async (transaction) => {
          const current = await transaction.get(cronLease);
          if (current.get('owner') === owner) transaction.delete(cronLease);
        });
      } catch (error: unknown) {
        console.error('No se pudo liberar el bloqueo del proceso programado:', error);
      }
      auditRunning = false;
    }
  })();
});
app.use(
  '/api/stripe',
  createStripeRouter(async (token) => {
    const decodedToken = await adminAuth.verifyIdToken(token);
    return { uid: decodedToken.uid };
  }),
);
app.use('/webhook', createStripeWebhookRouter());
app.use(
  '/api/disclosures',
  createDisclosureRouter(async (token) => {
    const decodedToken = await adminAuth.verifyIdToken(token);
    return { uid: decodedToken.uid };
  }),
);
app.post('/api/contracts', async (req, res) => {
  const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) { res.status(401).json({ error: 'Inicia sesión antes de guardar contratos.' }); return; }
  let identity;
  try { identity = await adminAuth.verifyIdToken(token); }
  catch { res.status(401).json({ error: 'La sesión no es válida.' }); return; }
  const body: unknown = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'La solicitud no es válida.' }); return;
  }
  const data = body as Record<string, unknown>;
  if (!Array.isArray(data['contracts']) || data['contracts'].length < 1 ||
      data['contracts'].length > 80 || typeof data['bulk'] !== 'boolean' ||
      (!data['bulk'] && data['contracts'].length !== 1)) {
    res.status(400).json({ error: 'Selecciona entre 1 y 80 contratos válidos.' }); return;
  }
  const entries: { brandName: string; amount: number; startDate: Date; endDate: Date; videoUrl: string }[] = [];
  function parseDate(value: unknown, end: boolean): Date {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Usa fechas con formato AAAA-MM-DD.');
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      throw new Error('Revisa las fechas del contrato.');
    }
    return new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}-06:00`);
  }
  try {
    for (const [index, raw] of data['contracts'].entries()) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Fila ${index + 1}: contrato inválido.`);
      const contract = raw as Record<string, unknown>;
      const brandName = typeof contract['brandName'] === 'string' ? contract['brandName'].trim() : '';
      const amount = contract['amount'];
      const videoUrl = typeof contract['videoUrl'] === 'string' ? contract['videoUrl'].trim() : '';
      if (!brandName || brandName.length > 120 || typeof amount !== 'number' ||
          !Number.isFinite(amount) || amount < 0 || !videoUrl || videoUrl.length > 2048) {
        throw new Error(`Fila ${index + 1}: revisa la marca, el monto y el enlace.`);
      }
      const url = parsePublicHttpUrl(videoUrl);
      if (url.pathname === '/' || !getVideoPlatform(videoUrl)) {
        throw new Error(`Fila ${index + 1}: pega un enlace de video válido.`);
      }
      const startDate = parseDate(contract['startDate'], false);
      const endDate = parseDate(contract['endDate'], true);
      if (endDate < startDate) throw new Error(`Fila ${index + 1}: el vencimiento es anterior al inicio.`);
      entries.push({ brandName, amount, startDate, endDate, videoUrl });
    }
  } catch (error: unknown) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Revisa los datos de tus contratos.' }); return;
  }
  try {
    const userRef = firestore.collection('users').doc(identity.uid);
    const lockRef = firestore.collection('_contract_quotas').doc(identity.uid);
    const existing = firestore.collection('contracts').where('userId', '==', identity.uid);
    const nested = userRef.collection('contracts');
    const refs = entries.map(() => firestore.collection('contracts').doc());
    const result = await firestore.runTransaction(async (transaction) => {
      const [profile, , legacy, newContracts] = await Promise.all([
        transaction.get(userRef), transaction.get(lockRef), transaction.get(existing), transaction.get(nested),
      ]);
      const plan = resolvePlan(profile.data() ?? null, { email: identity.email, emailVerified: identity.email_verified });
      if (data['bulk'] && !PLAN_LIMITS[plan].bulkImport) return { error: 'Tu plan no incluye la importación masiva.' };
      const active = [...legacy.docs, ...newContracts.docs].filter((doc) => doc.get('status') !== 'completed').length;
      if (active + entries.length > PLAN_LIMITS[plan].activeContracts) {
        return { error: `Tu plan permite hasta ${PLAN_LIMITS[plan].activeContracts} contratos activos.` };
      }
      transaction.set(lockRef, { updatedAt: Timestamp.now() });
      for (const [index, entry] of entries.entries()) {
        const ref = refs[index];
        transaction.create(ref, {
          userId: identity.uid, brandName: entry.brandName, campaignName: entry.brandName,
          amount: entry.amount, startDate: Timestamp.fromDate(entry.startDate), endDate: Timestamp.fromDate(entry.endDate),
          linkOrNote: '', videoUrl: entry.videoUrl, status: 'active', exclusiveKeywords: [], alertSent: false,
        });
        if (entry.endDate.getTime() < Date.now()) {
          const now = Timestamp.now();
          transaction.create(firestore.collection('alertas').doc(ref.id), {
            userId: identity.uid, contractId: ref.id, tipo: 'contract_expiration',
            mensaje: `Contrato vencido con ${entry.brandName}: revisa si el enlace sigue publicado en tu video para no regalar publicidad gratis.`,
            url: '', leida: false, createdAt: now, fechaCreacion: now,
          });
        }
      }
      return { ids: refs.map((ref) => ref.id) };
    });
    if (result.error) { res.status(403).json({ error: result.error }); return; }
    res.status(201).json({ ids: result.ids });
  } catch (error: unknown) {
    console.error('No se pudieron guardar los contratos:', error);
    res.status(500).json({ error: 'No se pudieron guardar los contratos. Inténtalo de nuevo.' });
  }
});

app.get('/api/contracts/:id/proof', async (req, res) => {
  const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) { res.status(401).json({ error: 'Inicia sesión para descargar el comprobante.' }); return; }
  let identity;
  try { identity = await adminAuth.verifyIdToken(token); }
  catch { res.status(401).json({ error: 'La sesión no es válida.' }); return; }
  const id = req.params.id;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    res.status(400).json({ error: 'El identificador del contrato no es válido.' }); return;
  }
  try {
    const [profile, contract] = await Promise.all([
      firestore.collection('users').doc(identity.uid).get(),
      firestore.collection('contracts').doc(id).get(),
    ]);
    const plan = resolvePlan(profile.data() ?? null, { email: identity.email, emailVerified: identity.email_verified });
    if (!PLAN_LIMITS[plan].pdfReports) {
      res.status(403).json({ error: 'Tu plan no incluye comprobantes PDF.' }); return;
    }
    const data = contract.data();
    if (!contract.exists || data?.['userId'] !== identity.uid) {
      res.status(404).json({ error: 'No se encontró el contrato.' }); return;
    }
    const startDate = dateValue(data['startDate']);
    const endDate = dateValue(data['endDate']) ?? dateValue(data['expirationDate']);
    if (!startDate || !endDate || typeof data['brandName'] !== 'string' ||
        typeof data['videoUrl'] !== 'string') {
      res.status(422).json({ error: 'El contrato no tiene los datos necesarios para el comprobante.' }); return;
    }
    const statuses: Record<string, string> = {
      active: 'Activo en el registro; confirma la fecha de vencimiento',
      pending: 'Pendiente de revisión',
      expired: data['enlaceSigueActivo'] === true ? 'Vencido; se detectó el enlace en una revisión' : 'Vencido; revisar el enlace',
      completed: 'Seguimiento finalizado',
    };
    const status = typeof data['status'] === 'string' ? statuses[data['status']] : undefined;
    if (!status) { res.status(422).json({ error: 'El estado del contrato no es válido.' }); return; }
    const proof = generateContractProof({
      brandName: data['brandName'], startDate, endDate, videoUrl: data['videoUrl'],
      status, lastReview: dateValue(data['ultimaRevisionContrato']),
    });
    res.status(200).set({
      'Cache-Control': 'no-store', 'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="Vidoo-comprobante.pdf"',
    }).send(proof);
  } catch (error: unknown) {
    console.error('No se pudo generar el comprobante:', error);
    res.status(500).json({ error: 'No se pudo generar el comprobante.' });
  }
});
app.use('/api/contracts', createContractReviewRouter(
  async (token) => ({ uid: (await adminAuth.verifyIdToken(token)).uid }),
  (contractId, userId) => queueContractReview(firestore, contractId, userId, true),
  processQueuedContractReview,
));
app.use(
  '/api',
  createImmediateProcessingRouter(
    async (token) => {
      const decodedToken = await adminAuth.verifyIdToken(token);
      return { uid: decodedToken.uid };
    },
    async (userId) => {
      const profile = await firestore.collection('users').doc(userId).get();
      return profile.exists ? profile.data() ?? null : null;
    },
    processAuditImmediately,
    processPriceImmediately,
    undefined,
    async (userId, requestId) => {
      const ref = firestore.collection('solicitudes_precios').doc(requestId);
      const snapshot = await ref.get();
      if (!snapshot.exists) return 'deleted';
      if (snapshot.data()?.['userId'] !== userId) return 'forbidden';
      await ref.delete();
      return 'deleted';
    },
  ),
);
app.delete('/api/sources/:id', async (req, res) => {
  const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    res.status(401).json({ error: 'Inicia sesión para quitar la fuente guardada.' });
    return;
  }
  let userId: string;
  try {
    userId = (await adminAuth.verifyIdToken(token)).uid;
  } catch {
    res.status(401).json({ error: 'La sesión no es válida.' });
    return;
  }
  const sourceId = req.params.id?.trim();
  if (!sourceId || sourceId.length > 512 || sourceId.includes('/')) {
    res.status(400).json({ error: 'El identificador de la fuente no es válido.' });
    return;
  }
  try {
    await firestore.collection('users').doc(userId).collection('monitored_sources').doc(sourceId).delete();
    res.status(200).json({ ok: true, deletedId: sourceId });
  } catch (error: unknown) {
    console.error(`No se pudo eliminar la fuente ${sourceId} del usuario ${userId}:`, error);
    res.status(500).json({ error: 'No se pudo quitar la fuente guardada.' });
  }
});

app.delete('/api/sources', async (req, res) => {
  const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    res.status(401).json({ error: 'Inicia sesión para quitar las fuentes guardadas.' });
    return;
  }
  let userId: string;
  try {
    userId = (await adminAuth.verifyIdToken(token)).uid;
  } catch {
    res.status(401).json({ error: 'La sesión no es válida.' });
    return;
  }
  try {
    const sources = await firestore.collection('users').doc(userId).collection('monitored_sources').listDocuments();
    for (let index = 0; index < sources.length; index += 500) {
      const batch = firestore.batch();
      for (const source of sources.slice(index, index + 500)) batch.delete(source);
      await batch.commit();
    }
    res.status(200).json({ ok: true, deletedCount: sources.length });
  } catch (error: unknown) {
    console.error(`No se pudieron eliminar las fuentes del usuario ${userId}:`, error);
    res.status(500).json({ error: 'No se pudieron quitar todas las fuentes guardadas.' });
  }
});
app.use(
  '/api/reports/pdf',
  createPdfReportRouter(
    async (token) => {
      const decodedToken = await adminAuth.verifyIdToken(token);
      return { uid: decodedToken.uid };
    },
    async (userId) => {
      const profile = await firestore.collection('users').doc(userId).get();
      return profile.exists ? profile.data() ?? null : null;
    },
    async (userId) => {
      const [scans, alerts, contracts] = await Promise.all([
        firestore.collection('scans_history').where('userId', '==', userId).get(),
        firestore.collection('alertas').where('userId', '==', userId).get(),
        firestore.collection('contracts').where('userId', '==', userId).get(),
      ]);
      return {
        scans: scans.docs.map((scan) => scan.data()),
        brandDealAlerts: alerts.docs.map((alert) => alert.data()),
        contracts: contracts.docs.map((contract) => contract.data()),
      };
    },
  ),
);

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/health', (_req, res) => {
  res.status(200).json({ ok: true });
});

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT debe ser un entero entre 1 y 65535.');
}

if (require.main === module) {
  app.listen(port, () => {
    console.info(`Vidoo API escuchando en el puerto ${port}.`);
  });
}

export { app };
