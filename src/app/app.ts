import { DatePipe, DecimalPipe, NgClass, NgFor, NgIf, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  Auth,
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Unsubscribe as AuthUnsubscribe,
  type User,
} from '@angular/fire/auth';
import {
  Firestore,
  Timestamp,
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  updateDoc,
  where,
  type Unsubscribe,
} from '@angular/fire/firestore';
import { environment } from '../environments/environment';
const PRICE_CARD_EXIT_TRANSITION_MS = 180;
const LEGAL_ANALYSIS_TIMEOUT_MS = 15_000;
const CHECKOUT_REQUEST_TIMEOUT_MS = 45_000;
const MAX_VIDEOS_POR_LOTE = 25;
const ADMIN_EMAILS = ['abrahamtorresv14@gmail.com'];

function getErrorDetails(error: unknown): string {
  if (error !== null && typeof error === 'object') {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
    const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
    const details = [code, message].filter(Boolean).join(': ');
    if (details) {
      return details;
    }
  }
  return String(error);
}

async function getApiResponseError(response: Response): Promise<string> {
  let message = `HTTP ${response.status}`;
  if (response.headers.get('content-type')?.includes('application/json')) {
    const body: unknown = await response.json();
    if (
      body !== null &&
      typeof body === 'object' &&
      'error' in body &&
      typeof body.error === 'string'
    ) {
      message = body.error;
    }
  }
  if (response.status === 404 && message === `HTTP ${response.status}`) {
    return 'HTTP 404: Esta página no existe o el enlace está caído.';
  }
  if ((response.status === 403 || response.status === 429) && message === `HTTP ${response.status}`) {
    return `HTTP ${response.status}: Este sitio bloquea revisiones automáticas; revísalo manual.`;
  }
  return message;
}

function getMassAuditErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/\b404\b|no existe|enlace está caído/i.test(message)) {
    return 'Esta página no existe o el enlace está caído.';
  }
  if (/\b403\b|\b429\b|bloquea|demasiadas solicitudes/i.test(message)) {
    return 'Este sitio bloquea revisiones automáticas; revísalo manual.';
  }
  if (/page\.screenshot|timeout|tardó demasiado/i.test(message)) {
    return 'La plataforma tardó demasiado en responder; intenta revisar este video de nuevo en unos segundos.';
  }
  return message && message !== 'Failed to fetch'
    ? message
    : 'No se pudo completar la revisión. Comprueba tu conexión e inténtalo de nuevo.';
}

type AuditPlatform = 'tiktok' | 'youtube' | 'instagram' | 'facebook' | 'snapchat' | 'desconocido';

function plataformaVideo(url: string): Exclude<AuditPlatform, 'desconocido'> | null {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || /\s/.test(url)) return null;
    const host = parsed.hostname.toLowerCase();
    if (/^(?:(?:www|m)\.)?youtube\.com$/.test(host)) {
      return (parsed.pathname === '/watch' && /^[\w-]{11}$/.test(parsed.searchParams.get('v') ?? '')) ||
        /^\/(?:shorts|embed|live)\/[\w-]{11}$/.test(parsed.pathname) ? 'youtube' : null;
    }
    if (host === 'youtu.be') return /^\/[\w-]{11}$/.test(parsed.pathname) ? 'youtube' : null;
    if (/^(?:(?:www|m|vm|vt)\.)?tiktok\.com$/.test(host)) return 'tiktok';
    const isDomain = (domain: string) => host === domain || host.endsWith(`.${domain}`);
    if (isDomain('instagram.com') || isDomain('instagr.am')) return 'instagram';
    if (isDomain('facebook.com') || isDomain('fb.com') || isDomain('fb.watch')) return 'facebook';
    if (isDomain('snapchat.com') || isDomain('snap.com')) return 'snapchat';
    return null;
  } catch {
    return null;
  }
}

interface CreatorAlert {
  id: string;
  userId: string;
  tipo: string;
  mensaje: string;
  url: string;
  leida: boolean;
  createdAt: Timestamp;
}

interface ScheduledAlert {
  id: string;
  mensaje: string;
  leida: boolean;
  createdAt: Timestamp;
}

interface AuditLinkIssue {
  url: string;
  status: 'roto' | 'agotado';
}

interface BrandDeal {
  id: string;
  brandName: string;
  campaignName: string;
  amount: number;
  startDate: Timestamp;
  endDate: Timestamp;
  linkOrNote: string;
  status: 'active' | 'pending' | 'expired' | 'completed';
  enlaceSigueActivo?: boolean;
  videoUrl?: string | null;
}

interface PriceHistoryEntry {
  precio: number;
  fecha: Date;
  tienda: string;
}

interface PriceWatchdogCard {
  id: string;
  userId: string;
  urlVideo: string;
  precioEsperado?: number;
  precioReal?: number;
  precioAnterior?: number | null;
  variacionPorcentual?: number | null;
  tendenciaPrecio?: 'SUBIO' | 'BAJO' | 'ESTABLE';
  historialPrecios: PriceHistoryEntry[];
  resultadoSemaforo?: 'match' | 'changed' | 'error';
  mensajeSemaforo?: string;
  isPreviewSimulation?: boolean;
  [field: string]: unknown;
}

interface ToolGuide {
  number: '1' | '2' | '3' | '4';
  icon: string;
  title: string;
  originalName: string;
  colorClasses: string;
  badgeClasses: string;
  purpose: string;
  supportedSources: string;
  steps: [string, string, string];
  example: string;
}

interface LegalDisclosureAssessment {
  legalRisk: boolean;
  mensajeLegal: string | null;
  sugerenciaLegal: string | null;
}

type MassAuditKind = 'channel' | 'link-in-bio' | 'batch';
type SubscriptionPlan = 'free' | 'creator' | 'pro';
interface ContractInput {
  brandName: string;
  amount: number;
  startDate: string;
  endDate: string;
  videoUrl: string;
}
interface ContractImportRow {
  brandName: string | number | null;
  amount: string | number | null;
  startDate: string | number | null;
  endDate: string | number | null;
  videoUrl: string | number | null;
}

function textoSeguroContrato(valor: unknown): string {
  return String(valor ?? '').trim();
}

function filaImportacionVacia(): ContractImportRow {
  return { brandName: '', amount: '', startDate: '', endDate: '', videoUrl: '' };
}

function separarFilasImportacion(text: string): string[][] {
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim()).map((row) => {
    const delimiter = row.includes('\t') ? '\t' : row.includes('|') ? '|' : ',';
    const fields: string[] = [];
    let value = '';
    let quoted = false;
    for (let i = 0; i < row.length; i++) {
      if (row[i] === '"') {
        if (quoted && row[i + 1] === '"') { value += '"'; i++; }
        else quoted = !quoted;
      } else if (row[i] === delimiter && !quoted) {
        fields.push(value.trim());
        value = '';
      } else {
        value += row[i];
      }
    }
    fields.push(value.trim());
    if (quoted) throw new Error('Revisa las comillas del archivo o de las filas pegadas.');
    return fields;
  });
}

interface MonitoredSource {
  id: string;
  kind: MassAuditKind;
  urls: string[];
  automatic: boolean;
  report: MassAuditReport;
  nextPageToken: string | null;
  auditedVideoIds: string[];
  channelId: string | null;
  updatedAt: Timestamp;
}

interface MassAuditReport {
  analyzed: number;
  healthy: number;
  broken: number;
  withoutDisclosure: number;
  items: {
    url: string;
    title?: string;
    publishedAt?: string;
    status?: 'not_found' | 'protected_active';
    legalRisk: boolean | null;
    error: string | null;
    links: { url: string; status: 'ok' | 'roto' | 'agotado' | 'desconocido' }[];
  }[];
}

type MassAuditItem = MassAuditReport['items'][number];
type MassAuditFilter = 'all' | 'problems' | 'ok';

function isMassAuditReport(value: unknown): value is MassAuditReport {
  if (!value || typeof value !== 'object') return false;
  const report = value as Record<string, unknown>;
  return ['analyzed', 'healthy', 'broken', 'withoutDisclosure'].every(
    (key) => Number.isSafeInteger(report[key]) && Number(report[key]) >= 0,
  ) && Array.isArray(report['items']) && report['items'].every((item: unknown) => {
    if (!item || typeof item !== 'object') return false;
    const data = item as Record<string, unknown>;
    return typeof data['url'] === 'string' &&
      (data['title'] === undefined || typeof data['title'] === 'string') &&
      (data['publishedAt'] === undefined || typeof data['publishedAt'] === 'string') &&
      (data['status'] === undefined ||
        data['status'] === 'not_found' ||
        data['status'] === 'protected_active') &&
      (data['error'] === null || typeof data['error'] === 'string') &&
      (data['legalRisk'] === null || typeof data['legalRisk'] === 'boolean') &&
      Array.isArray(data['links']) && data['links'].every((link: unknown) => {
        if (!link || typeof link !== 'object') return false;
        const entry = link as Record<string, unknown>;
        return typeof entry['url'] === 'string' &&
          ['ok', 'roto', 'agotado', 'desconocido'].includes(String(entry['status']));
      });
  });
}

@Component({
  selector: 'app-root',
  imports: [DatePipe, DecimalPipe, FormsModule, NgClass, NgFor, NgIf, NgTemplateOutlet],
  styleUrls: ['./app.css', './app-brand.css', './app-audit-results.css'],
  templateUrl: './app.html',
})
export class App implements OnInit, OnDestroy {
  private readonly auth = inject(Auth);
  private readonly db = inject(Firestore);
  private readonly apiBaseUrl = environment.apiUrl.replace(/\/+$/, '');

  massAuditKind: MassAuditKind = 'channel';
  massAuditInput = '';
  massAuditAutomatic = false;
  massAuditRunning = false;
  massAuditError = '';
  massAuditReport: MassAuditReport | null = null;
  massAuditFilter: MassAuditFilter = 'all';
  monitoredSources: MonitoredSource[] = [];
  massNextPageToken: string | null = null;
  massAuditedVideoIds: string[] = [];
  massChannelId: string | null = null;
  massActiveSourceId: string | null = null;
  fuentesEnEliminacion = new Set<string>();
  limpiandoFuentes = false;
  massBatchUrls: string[] = ['', '', '', '', ''];
  manualDescriptionUrl: string | null = null;
  manualDescriptionText = '';
  readonly pageSize = 50;
  currentPage = 1;
  private hasLoadedLatestMonitoredSource = false;

  videosEntrada: { url: string }[] = [{ url: '' }];
  plataformaSeleccionada: Exclude<AuditPlatform, 'desconocido'> = 'youtube';
  readonly maxVideosPorLote = MAX_VIDEOS_POR_LOTE;
  enviandoVideos = false;
  mensajeVideos = '';
  errorVideos = '';
  casillasInvalidas = new Set<number>();

  private readonly changeDetector = inject(ChangeDetectorRef);
  private unsubscribeAuthListener?: AuthUnsubscribe;
  private unsubscribePriceListener?: Unsubscribe;
  private unsubscribeAuditListener?: Unsubscribe;
  private unsubscribeAlertsListener?: Unsubscribe;
  private unsubscribeScheduledAlertsListener?: Unsubscribe;
  private unsubscribeContractsListener?: Unsubscribe;
  private unsubscribeScansListener?: Unsubscribe;
  private unsubscribeSubscriptionListener?: Unsubscribe;
  private unsubscribeMonitoredSourcesListener?: Unsubscribe;

  usuarioActual: User | null = null;
  isSubscribed = false;
  subscribedPlan: SubscriptionPlan = 'free';
  previewPlan: SubscriptionPlan | null = null;
  previewPremiumOverride: boolean | null = null;
  isSubscribing = false;
  isStartingCheckout = false;
  startingCheckoutPlan: 'creator' | 'pro' | null = null;
  subscriptionError = '';
  autenticacionLista = false;
  isQuickGuideOpen = false;
  readonly toolGuides: ToolGuide[] = [
    {
      number: '1',
      icon: '🔗',
      title: '1. Revisa tus Videos',
      originalName: 'Enlaces y aviso legal',
      colorClasses: 'guide-blue border-blue-500',
      badgeClasses: 'badge-blue bg-blue-600 text-white',
      purpose:
        'Revisa tus enlaces y detecta posibles avisos de publicidad faltantes en un solo análisis.',
      supportedSources:
        'Videos de YouTube, TikTok, Instagram, Facebook o Snapchat; revisa enlaces de Amazon, Mercado Libre, Walmart, AliExpress y cualquier tienda online.',
      steps: [
        'Copia el enlace de tu video o publicación en YouTube, TikTok, Instagram, Facebook o Snapchat.',
        'Pega tus enlaces en la caja de revisión y presiona “Analizar enlaces”.',
        'Revisa los enlaces afectados y, si se detecta riesgo legal, añade un aviso como #publicidad.',
      ],
      example:
        'Tu video de TikTok recomienda una cafetera. Si la página del producto deja de funcionar o se agota, Vidoo te avisa para cambiar el enlace.',
    },
    {
      number: '2',
      icon: '🤝',
      title: '2. Control de Patrocinios',
      originalName: 'Brand Deal Tracker',
      colorClasses: 'guide-amber border-amber-500',
      badgeClasses: 'badge-amber bg-amber-600 text-white',
      purpose:
        'Cuando una marca te paga por poner su enlace durante uno o tres meses y se te olvida quitarlo al terminar el contrato, le estás regalando publicidad gratis.',
      supportedSources:
        'Videos y publicaciones auditables de YouTube, TikTok, Instagram, Facebook o Snapchat; puedes registrar el enlace del acuerdo.',
      steps: [
        'Escribe el nombre de la marca y pega el enlace de tu video patrocinado en YouTube, TikTok, Instagram, Facebook o Snapchat.',
        'Elige la fecha en que vence tu contrato.',
        'Cuando llegue esa fecha, la app revisa si el enlace sigue puesto y te alerta para que lo quites o cobres una renovación.',
      ],
      example:
        'Tu acuerdo con una marca vence el 30 de junio. Si se detecta la marca en tu video, Vidoo te avisa para que la retires o negocies una renovación.',
    },
  ];
  readonly supportedVideoPlatforms =
    'YouTube, TikTok, Instagram, Facebook y Snapchat. X/Twitter, blogs y otras páginas no se pueden auditar como video; los enlaces web encontrados en las descripciones compatibles sí se revisan.';
  readonly supportedStores =
    'Amazon, Mercado Libre, Walmart y Liverpool tienen lectura específica de precios. En AliExpress y otras tiendas se intenta leer el precio si la página lo muestra en un formato compatible.';
  enlacesCorrectos = 0;
  patrociniosVencen = 0;
  riesgoMulta = 0;
  brokenLinksCount = 0;
  legalInfractionsCount = 0;
  priceAlertsCount = 0;
  auditErrors: {
    id: string;
    collectionName: 'monitores' | 'solicitudes_auditoria';
    urlVideo: string;
    errorMessage: string;
    status: string;
    plataforma: AuditPlatform;
    userId?: string;
    enlacesTotales?: number;
    enlacesRotos?: number;
    enlacesAgotados?: number;
    resultadoLegal?: string;
    nivelRiesgo?: string;
    mensajeLegal?: string;
    sugerenciaLegal?: string;
    reportId?: string;
  }[] = [];
  auditLinkIssues = new Map<string, AuditLinkIssue[]>();
  copyDisclosureMessage = '';

  // Variables para la Herramienta 2: Price Watchdog
  watchdogUrl: string = '';
  watchdogExpectedPrice: any = null;
  watchdogPlatform: string = 'Amazon';
  priceWatchSimulationMessage = '';
  legalDescription = '';
  legalDisclosureResult: LegalDisclosureAssessment | null = null;
  legalAnalysisError = '';
  isAnalyzingLegal = false;
  priceWatchdogResults: PriceWatchdogCard[] = [];
  alertas: CreatorAlert[] = [];
  alertasProgramadas: ScheduledAlert[] = [];
  centroAlertasAbierto = false;
  centroAlertasError = '';
  alertasCargadas = false;
  alertasError = '';
  limpiandoAlertas = false;
  alertasEnEliminacion = new Set<string>();
  brandDeals: BrandDeal[] = [];
  isDownloadingReport = false;
  reportDownloadError = '';
  authError = '';
  isStartingDemoSession = false;
  brandName = '';
  brandDealAmount: number | null = null;
  brandDealStartDate = new Date().toISOString().slice(0, 10);
  brandDealEndDate = '';
  brandDealVideoUrl = '';
  brandDealError = '';
  importacionAbierta = false;
  contratosImportRows: ContractImportRow[] = [
    filaImportacionVacia(),
    filaImportacionVacia(),
    filaImportacionVacia(),
  ];
  guardandoContratos = false;
  mensajeContratos = '';
  contratosDescargando = new Set<string>();
  contratosEnRevision = new Set<string>();
  mensajeRevisionContrato = '';
  errorRevisionContrato = '';
  deletingCardIds = new Set<string>();

  get isAdminUser(): boolean {
    return !!this.usuarioActual?.email &&
      ADMIN_EMAILS.includes(this.usuarioActual.email.toLowerCase());
  }

  get alertasSinLeer(): number {
    return this.alertasProgramadas.filter((alerta) => !alerta.leida).length;
  }

  async leerAlertaProgramada(id: string): Promise<void> {
    const userId = this.usuarioActual?.uid;
    if (!userId || !this.alertasProgramadas.some((alerta) => alerta.id === id)) return;
    try {
      await updateDoc(doc(this.db, 'users', userId, 'alerts', id), { leida: true });
    } catch (error: unknown) {
      console.error('No se pudo marcar la alerta como leída:', error);
      this.centroAlertasError = 'No se pudo marcar el aviso como leído. Inténtalo de nuevo.';
      this.changeDetector.markForCheck();
    }
  }

  get hasPremiumAccess(): boolean {
    return this.isAdminUser || this.isSubscribed;
  }

  get showPremiumFeatures(): boolean {
    return (this.isAdminUser ? this.previewPremiumOverride : null) ?? this.hasPremiumAccess;
  }

  get displayedPlan(): SubscriptionPlan {
    return (this.isAdminUser ? this.previewPlan : null) ??
      (this.isAdminUser ? 'free' : this.subscribedPlan);
  }

  get limiteContratosActivos(): number {
    return this.displayedPlan === 'pro' ? 80 : this.displayedPlan === 'creator' ? 25 : 3;
  }

  get contratosActivos(): number {
    return this.brandDeals.filter((contract) => contract.status !== 'completed').length;
  }

  async descargarComprobante(contrato: BrandDeal): Promise<void> {
    const user = this.usuarioActual;
    if (!user || !this.hasPremiumAccess || this.contratosDescargando.has(contrato.id)) return;
    this.contratosDescargando.add(contrato.id);
    this.brandDealError = '';
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/contracts/${encodeURIComponent(contrato.id)}/proof`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(await getApiResponseError(response));
      if (this.usuarioActual?.uid !== user.uid) {
        throw new Error('La sesión cambió después de guardar. Revisa los contratos de la cuenta anterior.');
      }
      if (!response.headers.get('content-type')?.includes('application/pdf')) {
        throw new Error('El servidor no devolvió un comprobante PDF.');
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error('El comprobante PDF está vacío.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      try {
        link.href = url;
        link.download = 'Vidoo-comprobante.pdf';
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        URL.revokeObjectURL(url);
      }
    } catch (error: unknown) {
      console.error('No se pudo descargar el comprobante:', error);
      this.brandDealError = `No se pudo descargar el comprobante: ${getErrorDetails(error)}`;
    } finally {
      this.contratosDescargando.delete(contrato.id);
      this.changeDetector.markForCheck();
    }
  }

  resetGlobalCounters(): void {
    this.brokenLinksCount = 0;
    this.legalInfractionsCount = 0;
    this.priceAlertsCount = 0;
    this.riesgoMulta = 0;
    this.enlacesCorrectos = 0;
    this.patrociniosVencen = 0;
  }

  get limiteMensualVideosVidoo(): number {
    if (this.isAdminUser) return Number.POSITIVE_INFINITY;
    if (this.displayedPlan === 'pro') return 150;
    return 50;
  }

  get textoLimitePaginacionVidoo(): string {
    if (this.isAdminUser) return 'Modo Admin: límite ilimitado';
    if (this.displayedPlan === 'pro') return 'Llegaste al límite mensual de 150 videos';
    return 'Límite de 50 videos alcanzado · Pasa a Pro para auditar 50 más';
  }

  get puedeAuditarMasVideosAntiguos(): boolean {
    return this.massAuditKind === 'channel' &&
      !!this.massNextPageToken &&
      this.massAuditedVideoIds.length < this.limiteMensualVideosVidoo;
  }

  async auditarSiguientes50Videos(): Promise<void> {
    const user = this.usuarioActual;
    if (!user || this.massAuditRunning || !this.puedeAuditarMasVideosAntiguos ||
        !this.massNextPageToken) return;
    this.massAuditRunning = true;
    this.massAuditError = '';
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/audit/channel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: this.massAuditInput.trim(),
          pageToken: this.massNextPageToken,
          automatic: this.massAuditAutomatic,
        }),
      });
      if (!response.ok) throw new Error(await getApiResponseError(response));
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || !('report' in result) ||
          !isMassAuditReport(result.report)) {
        throw new Error('El servidor devolvió un resultado incompleto.');
      }
      if (this.usuarioActual?.uid !== user.uid) return;
      if (this.massAuditReport) {
        const existingItems = this.massAuditReport.items;
        const merged = new Map<string, MassAuditItem>();
        for (const item of [...existingItems, ...result.report.items]) merged.set(item.url, item);
        const items = [...merged.values()];
        this.massAuditReport = {
          items,
          analyzed: items.filter((item) => item.error === null).length,
          healthy: items.flatMap((item) => item.links).filter((link) => link.status === 'ok').length,
          broken: items.flatMap((item) => item.links).filter((link) => link.status === 'roto' || link.status === 'agotado').length,
          withoutDisclosure: items.filter((item) => item.legalRisk === true).length,
        };
      } else {
        this.massAuditReport = result.report;
      }
      this.massNextPageToken =
        'nextPageToken' in result && typeof result.nextPageToken === 'string'
          ? result.nextPageToken
          : null;
      this.massAuditedVideoIds =
        'auditedVideoIds' in result && Array.isArray(result.auditedVideoIds)
          ? result.auditedVideoIds.filter((id): id is string => typeof id === 'string')
          : this.massAuditedVideoIds;
    } catch (error: unknown) {
      console.error('No se pudo auditar el siguiente lote de videos:', error);
      this.massAuditError = getMassAuditErrorMessage(error);
    } finally {
      this.massAuditRunning = false;
      this.changeDetector.markForCheck();
    }
  }

  async runMassAudit(): Promise<void> {
    const user = this.usuarioActual;
    if (!user || this.massAuditRunning) return;
    const input = this.massAuditKind === 'batch'
      ? this.massBatchUrls.map((url) => url.trim()).filter(Boolean).join('\n')
      : this.massAuditInput.trim();
    if (!input) {
      this.massAuditError = 'Pega al menos un enlace para empezar.';
      return;
    }
    if (this.massAuditAutomatic && !this.hasPremiumAccess) {
      this.massAuditError = 'La vigilancia semanal requiere un plan de pago.';
      return;
    }
    const kind = this.massAuditKind;
    const body = kind === 'batch'
      ? { urls: input.split(/[\s,]+/), automatic: this.massAuditAutomatic }
      : { url: input, automatic: this.massAuditAutomatic };
    this.massAuditRunning = true;
    this.massAuditError = '';
    this.massAuditReport = null;
    this.resetGlobalCounters();
    this.massAuditFilter = 'all';
    this.currentPage = 1;
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/audit/${kind}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(await getApiResponseError(response));
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || !('report' in result) ||
          !isMassAuditReport(result.report)) {
        throw new Error('El servidor devolvió un resultado incompleto.');
      }
      if (this.usuarioActual?.uid === user.uid) {
        this.massAuditReport = result.report;
        this.massNextPageToken =
          'nextPageToken' in result && typeof result.nextPageToken === 'string'
            ? result.nextPageToken
            : null;
        this.massAuditedVideoIds =
          'auditedVideoIds' in result && Array.isArray(result.auditedVideoIds)
            ? result.auditedVideoIds.filter((id): id is string => typeof id === 'string')
            : [];
        this.massActiveSourceId =
          'sourceId' in result && typeof result.sourceId === 'string' ? result.sourceId : null;
        this.massChannelId =
          'channelId' in result.report && typeof result.report.channelId === 'string'
            ? result.report.channelId
            : null;
      }
    } catch (error: unknown) {
      console.error('No se pudo completar la revisión:', error);
      if (this.usuarioActual?.uid === user.uid) {
        this.massAuditError = getMassAuditErrorMessage(error);
      }
    } finally {
      this.massAuditRunning = false;
      this.changeDetector.markForCheck();
    }
  }

  verReporteGuardado(source: MonitoredSource): void {
    this.massAuditKind = source.kind;
    this.massAuditInput = source.urls.join('\n');
    if (source.kind === 'batch') {
      this.massBatchUrls = [...source.urls.slice(0, 25)];
      while (this.massBatchUrls.length < 5) this.massBatchUrls.push('');
    }
    this.massAuditAutomatic = source.automatic;
    this.massAuditReport = source.report;
    this.massNextPageToken = source.nextPageToken;
    this.massAuditedVideoIds = source.auditedVideoIds;
    this.massChannelId = source.channelId;
    this.massActiveSourceId = source.id;
    this.massAuditFilter = 'all';
    this.currentPage = 1;
    this.massAuditError = '';
    this.hasLoadedLatestMonitoredSource = true;
    this.changeDetector.markForCheck();
  }

  nombreFuenteGuardada(source: MonitoredSource): string {
    if (source.kind === 'channel') return 'Canal de YouTube';
    if (source.kind === 'link-in-bio') return 'Link en bio';
    return source.urls.length === 1 ? 'Video guardado' : `${source.urls.length} enlaces guardados`;
  }

  async quitarFuenteGuardada(source: MonitoredSource): Promise<void> {
    const user = this.usuarioActual;
    if (!user || this.fuentesEnEliminacion.has(source.id)) return;
    this.fuentesEnEliminacion.add(source.id);
    this.massAuditError = '';
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `${this.apiBaseUrl}/api/sources/${encodeURIComponent(source.id)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!response.ok) throw new Error(await getApiResponseError(response));
      if (this.massAuditInput === source.urls.join('\n') && this.massAuditReport === source.report) {
        this.massAuditReport = null;
        this.massAuditInput = '';
        this.massNextPageToken = null;
        this.massAuditedVideoIds = [];
        this.massChannelId = null;
        this.massActiveSourceId = null;
      }
      this.monitoredSources = this.monitoredSources.filter((item) => item.id !== source.id);
      if (!this.monitoredSources.length) this.resetGlobalCounters();
      this.massAuditError = '';
    } catch (error: unknown) {
      console.error('No se pudo quitar la fuente guardada:', error);
      this.massAuditError = `No se pudo quitar la fuente guardada: ${getErrorDetails(error)}`;
    } finally {
      this.fuentesEnEliminacion.delete(source.id);
      this.changeDetector.markForCheck();
    }
  }

  async quitarTodasFuentesGuardadas(): Promise<void> {
    const user = this.usuarioActual;
    if (!user || this.limpiandoFuentes || !this.monitoredSources.length) return;
    if (!window.confirm('¿Quieres quitar todas tus fuentes guardadas?')) return;
    this.limpiandoFuentes = true;
    this.massAuditError = '';
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/sources`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(await getApiResponseError(response));
      this.monitoredSources = [];
      this.resetGlobalCounters();
      this.massAuditReport = null;
      this.massAuditInput = '';
      this.massNextPageToken = null;
      this.massAuditedVideoIds = [];
      this.massChannelId = null;
      this.massActiveSourceId = null;
      this.massAuditError = '';
    } catch (error: unknown) {
      console.error('No se pudieron quitar todas las fuentes guardadas:', error);
      this.massAuditError = `No se pudieron quitar todas las fuentes guardadas: ${getErrorDetails(error)}`;
    } finally {
      this.limpiandoFuentes = false;
      this.changeDetector.markForCheck();
    }
  }

  estadoVideoAuditoria(item: MassAuditItem): 'ok' | 'problema' | 'pendiente' {
    if (item.status === 'not_found') return 'problema';
    if (item.status === 'protected_active') return 'pendiente';
    if (item.error) return 'pendiente';
    const brokenLink = item.links.some((link) => link.status === 'roto' || link.status === 'agotado');
    return brokenLink || item.legalRisk === true ? 'problema' : 'ok';
  }

  get resultadosAuditoriaFiltrados(): MassAuditItem[] {
    const items = this.massAuditReport?.items ?? [];
    if (this.massAuditFilter === 'all') return items;
    const wanted = this.massAuditFilter === 'problems' ? 'problema' : 'ok';
    return items.filter((item) => this.estadoVideoAuditoria(item) === wanted);
  }

  get videosAuditoriaPagina(): MassAuditItem[] {
    const items = this.resultadosAuditoriaFiltrados;
    const start = (this.currentPage - 1) * this.pageSize;
    return items.slice(start, start + this.pageSize);
  }

  get startIndexAuditoria(): number {
    const total = this.resultadosAuditoriaFiltrados.length;
    return total === 0 ? 0 : (this.currentPage - 1) * this.pageSize + 1;
  }

  agregarCasillaBatch(): void {
    if (this.massBatchUrls.length < 25) this.massBatchUrls.push('');
  }

  trackMassBatchIndex(index: number): number {
    return index;
  }

  textoEstadoSocial(item: MassAuditItem): string {
    if (item.status === 'not_found') {
      return 'Video o publicación eliminada (404) · Ya no está disponible';
    }
    if (item.status === 'protected_active') {
      return 'Enlace de publicación activo · La red social oculta la descripción sin sesión';
    }
    return '';
  }

  abrirDescripcionManual(item: MassAuditItem): void {
    this.manualDescriptionUrl = this.manualDescriptionUrl === item.url ? null : item.url;
    this.manualDescriptionText = '';
  }

  async revisarDescripcionManual(item: MassAuditItem): Promise<void> {
    const description = this.manualDescriptionText.trim();
    if (!description) {
      this.massAuditError = 'Pega la descripción antes de revisar.';
      return;
    }
    const links = [...new Set(description.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [])]
      .map((url) => url.replace(/[.,!?;:)\]}]+$/, ''));
    const legalRisk = /#(?:publicidad|ad)\b/i.test(description) === false &&
      /\b(?:patrocinad[oa]|promocionad[oa]|colaboración pagada|affiliate|código promocional)\b/i.test(description);
    item.status = undefined;
    item.error = null;
    item.legalRisk = legalRisk;
    item.links = links.map((url) => ({ url, status: 'desconocido' }));
    this.manualDescriptionUrl = null;
    this.manualDescriptionText = '';
    this.changeDetector.markForCheck();
  }

  quitarCasillaBatch(index: number): void {
    if (this.massBatchUrls.length <= 1) {
      this.massBatchUrls[0] = '';
      return;
    }
    this.massBatchUrls.splice(index, 1);
  }

  get isLinkEnBioAuditoria(): boolean {
    return this.massAuditKind === 'link-in-bio';
  }

  get endIndexAuditoria(): number {
    return Math.min(this.currentPage * this.pageSize, this.resultadosAuditoriaFiltrados.length);
  }

  get totalPaginasAuditoria(): number {
    return Math.max(1, Math.ceil(this.resultadosAuditoriaFiltrados.length / this.pageSize));
  }

  get rangoFechasAuditoria(): string {
    const videos = this.videosAuditoriaPagina;
    const dates = videos
      .map((video) => video.publishedAt ? new Date(video.publishedAt) : null)
      .filter((date): date is Date => date !== null && !Number.isNaN(date.getTime()))
      .sort((a, b) => b.getTime() - a.getTime());
    if (!dates.length) return '';
    const format = (date: Date) => new Intl.DateTimeFormat('es-MX', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
    return dates.length === 1
      ? format(dates[0])
      : `${format(dates[dates.length - 1])} – ${format(dates[0])}`;
  }

  establecerFiltroAuditoria(filter: MassAuditFilter): void {
    this.massAuditFilter = filter;
    this.currentPage = 1;
  }

  anteriorPaginaAuditoria(): void {
    if (this.currentPage > 1) this.currentPage -= 1;
  }

  async siguientePaginaAuditoria(): Promise<void> {
    const isLastDownloadedPage = this.endIndexAuditoria === this.resultadosAuditoriaFiltrados.length;
    if (this.currentPage < this.totalPaginasAuditoria) {
      this.currentPage += 1;
      return;
    }
    if (isLastDownloadedPage && this.massNextPageToken && this.puedeAuditarMasVideosAntiguos) {
      await this.auditarSiguientes50Videos();
      this.currentPage = this.totalPaginasAuditoria;
    }
  }

  formatoFechaVideo(publishedAt?: string): string {
    if (!publishedAt) return 'Fecha no disponible';
    const date = new Date(publishedAt);
    if (Number.isNaN(date.getTime())) return 'Fecha no disponible';
    return new Intl.DateTimeFormat('es-MX', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
  }

  contarResultadosAuditoria(filter: MassAuditFilter): number {
    const items = this.massAuditReport?.items ?? [];
    if (filter === 'all') return items.length;
    const wanted = filter === 'problems' ? 'problema' : 'ok';
    return items.filter((item) => this.estadoVideoAuditoria(item) === wanted).length;
  }

  enlaceCorto(url: string): string {
    try {
      const parsed = new URL(url);
      const path = parsed.pathname === '/' ? '' : parsed.pathname;
      const short = parsed.hostname.replace(/^www\./, '') + path;
      return short.length > 60 ? `${short.slice(0, 57)}…` : short;
    } catch {
      return url.slice(0, 60);
    }
  }

  togglePremiumPreview(): void {
    if (!this.isAdminUser) return;
    switch (this.displayedPlan) {
      case 'free':
        this.previewPlan = 'creator';
        break;
      case 'creator':
        this.previewPlan = 'pro';
        break;
      case 'pro':
        this.previewPlan = 'free';
        break;
    }
    this.previewPremiumOverride = this.previewPlan !== 'free';
    this.priceWatchSimulationMessage = '';
    if (!this.showPremiumFeatures) {
      this.priceWatchdogResults = this.priceWatchdogResults.filter(
        (card) => !card.isPreviewSimulation,
      );
    }
    this.changeDetector.markForCheck();
  }

  toggleQuickGuide(): void {
    this.isQuickGuideOpen = !this.isQuickGuideOpen;
  }

  get totalPeligro(): number {
    return this.auditErrors.filter((card) => {
      const status = card.status.toUpperCase();
      return (
        status === 'ERROR' ||
        card.resultadoLegal === 'RIESGO' ||
        (typeof card.enlacesRotos === 'number' && card.enlacesRotos > 0) ||
        (typeof card.enlacesAgotados === 'number' && card.enlacesAgotados > 0)
      );
    }).length + (this.legalDisclosureResult?.legalRisk ? 1 : 0);
  }

  get totalSeguro(): number {
    return this.auditErrors.filter(
      (card) =>
        card.status.toUpperCase() === 'PROCESADO' &&
        card.resultadoLegal === 'SEGURO' &&
        card.enlacesRotos === 0 &&
        (card.enlacesAgotados ?? 0) === 0,
    ).length + (this.legalDisclosureResult && !this.legalDisclosureResult.legalRisk ? 1 : 0);
  }

  get totalRiesgo(): number {
    return this.auditErrors.filter((card) => {
      const status = card.status.toUpperCase();
      const esFinalizada = status === 'PROCESADO' || status === 'WARNING';
      const esPeligrosa =
        status === 'ERROR' ||
        card.resultadoLegal === 'RIESGO' ||
        (typeof card.enlacesRotos === 'number' && card.enlacesRotos > 0) ||
        (typeof card.enlacesAgotados === 'number' && card.enlacesAgotados > 0);
      const esSegura =
        status === 'PROCESADO' &&
        card.resultadoLegal === 'SEGURO' &&
        card.enlacesRotos === 0 &&
        (card.enlacesAgotados ?? 0) === 0;
      return esFinalizada && !esPeligrosa && !esSegura;
    }).length;
  }

  ngOnInit(): void {
    void this.completarInicioConRedireccion();
    this.unsubscribeAuthListener = onAuthStateChanged(
      this.auth,
      (usuario) => {
        const previousUserId = this.usuarioActual?.uid;
        this.usuarioActual = usuario;
        this.autenticacionLista = true;
        if (usuario) {
          if (previousUserId !== usuario.uid) {
            this.detenerListenersDeFirestore();
            this.wakeBackendServer();
          }
          this.iniciarListenersDeFirestore();
        } else {
          this.detenerListenersDeFirestore();
        }
        this.changeDetector.markForCheck();
      },
      (error) => {
        this.autenticacionLista = true;
        console.error('No se pudo comprobar la sesión de Firebase Authentication:', error);
        window.alert('No se pudo verificar tu sesión. Recarga la página e inténtalo de nuevo.');
        this.changeDetector.markForCheck();
      },
    );
  }

  private async completarInicioConRedireccion(): Promise<void> {
    try {
      await getRedirectResult(this.auth);
    } catch (error: unknown) {
      console.error('No se pudo completar el inicio de sesión con Google por redirección:', error);
      this.authError =
        'No se pudo completar el inicio de sesión con Google. Verifica la configuración de autenticación e inténtalo de nuevo.';
      this.changeDetector.markForCheck();
    }
  }

  ngOnDestroy(): void {
    this.unsubscribeAuthListener?.();
    this.detenerListenersDeFirestore();
  }

  wakeBackendServer(): void {
    void fetch(`${this.apiBaseUrl}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(90_000),
    }).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    }).catch((error: unknown) => {
      console.warn('No se pudo activar el servidor en segundo plano:', error);
    });
  }

  async loginConGoogle(): Promise<void> {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    this.authError = '';
    try {
      await signInWithPopup(this.auth, provider);
    } catch (error: unknown) {
      const code =
        error !== null && typeof error === 'object' && 'code' in error
          ? error.code
          : undefined;
      if (code === 'auth/popup-blocked') {
        console.warn('La ventana de Google falló; se intentará iniciar sesión por redirección:', error);
        try {
          await signInWithRedirect(this.auth, provider);
        } catch (redirectError: unknown) {
          console.error('No se pudo iniciar sesión con Google por redirección:', redirectError);
          this.authError =
            'No se pudo iniciar sesión con Google por redirección. Verifica la configuración de autenticación e inténtalo de nuevo.';
        }
      } else if (code === 'auth/popup-closed-by-user') {
        this.authError = 'Cerraste la ventana de Google antes de terminar el inicio de sesión.';
      } else {
        console.error('No se pudo iniciar sesión con Google mediante ventana emergente:', error);
        this.authError =
          'No se pudo iniciar sesión con Google. Confirma que el acceso con Google esté habilitado en Firebase Authentication.';
      }
      this.changeDetector.markForCheck();
    }
  }

  async loginDemo(): Promise<void> {
    if (this.isStartingDemoSession) {
      return;
    }

    this.authError = '';
    this.isStartingDemoSession = true;
    try {
      await signInAnonymously(this.auth);
    } catch (error: unknown) {
      console.error('No se pudo iniciar la sesión de demostración:', error);
      const code =
        error !== null && typeof error === 'object' && 'code' in error
          ? error.code
          : undefined;
      this.authError =
        code === 'auth/operation-not-allowed'
          ? 'El acceso demo no está habilitado. Activa el proveedor Anónimo en Firebase Authentication.'
          : 'No se pudo iniciar la sesión demo. Inténtalo de nuevo.';
    } finally {
      this.isStartingDemoSession = false;
      this.changeDetector.markForCheck();
    }
  }

  async logout(): Promise<void> {
    try {
      await signOut(this.auth);
    } catch (error: unknown) {
      console.error('No se pudo cerrar la sesión:', error);
      window.alert('No se pudo cerrar la sesión. Inténtalo de nuevo.');
    }
  }

  async descargarReportePDF(): Promise<void> {
    const user = this.usuarioActual;
    if (!user) {
      this.reportDownloadError = 'Inicia sesión antes de descargar el reporte.';
      return;
    }
    if (this.isDownloadingReport) {
      return;
    }

    this.isDownloadingReport = true;
    this.reportDownloadError = '';
    this.changeDetector.markForCheck();
    try {
      const idToken = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/reports/pdf`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videos: this.massAuditReport?.items ?? [],
        }),
      });
      if (!response.ok) {
        let responseError = `HTTP ${response.status}`;
        if (response.headers.get('content-type')?.includes('application/json')) {
          const errorBody: unknown = await response.json();
          if (
            errorBody !== null &&
            typeof errorBody === 'object' &&
            'error' in errorBody &&
            typeof errorBody.error === 'string'
          ) {
            responseError += `: ${errorBody.error}`;
          }
        }
        throw new Error(`El servicio de reportes respondió con ${responseError}.`);
      }
      if (!response.headers.get('content-type')?.includes('application/pdf')) {
        throw new Error('El servicio no devolvió un reporte PDF.');
      }

      const report = await response.blob();
      if (report.size === 0) {
        throw new Error('El reporte PDF está vacío.');
      }

      const downloadUrl = URL.createObjectURL(report);
      const downloadLink = document.createElement('a');
      downloadLink.href = downloadUrl;
      downloadLink.download = 'Reporte-Vidoo.pdf';
      try {
        document.body.appendChild(downloadLink);
        downloadLink.click();
      } finally {
        downloadLink.remove();
        URL.revokeObjectURL(downloadUrl);
      }
    } catch (error: unknown) {
      const details = getErrorDetails(error);
      console.error(`No se pudo descargar el reporte PDF (${details}):`, error);
      this.reportDownloadError = `No se pudo descargar el reporte: ${details}`;
    } finally {
      this.isDownloadingReport = false;
      this.changeDetector.markForCheck();
    }
  }

  actualizarPlataforma(value: string): void {
    if (
      value === 'youtube' ||
      value === 'tiktok' ||
      value === 'instagram' ||
      value === 'facebook' ||
      value === 'snapchat'
    ) {
      this.plataformaSeleccionada = value;
    }
  }

  private obtenerPlataformaAuditoria(value: unknown): AuditPlatform {
    switch (typeof value === 'string' ? value.toLowerCase() : '') {
      case 'tiktok':
        return 'tiktok';
      case 'youtube':
        return 'youtube';
      case 'instagram':
        return 'instagram';
      case 'facebook':
        return 'facebook';
      case 'snapchat':
        return 'snapchat';
      default:
        return 'desconocido';
    }
  }

  private escucharFuentesMonitoreadas(): Unsubscribe {
    const userId = this.usuarioActual?.uid;
    if (!userId) return () => {};
    const fuentesQuery = query(
      collection(this.db, 'users', userId, 'monitored_sources'),
      orderBy('updatedAt', 'desc'),
    );
    return onSnapshot(fuentesQuery, (snapshot) => {
      if (this.usuarioActual?.uid !== userId) return;
      this.monitoredSources = snapshot.docs.flatMap((documento) => {
        const data = documento.data({ serverTimestamps: 'estimate' });
        const kind = data['kind'];
        const urls = data['urls'];
        const report = data['report'];
        if ((kind !== 'channel' && kind !== 'link-in-bio' && kind !== 'batch') ||
            !Array.isArray(urls) || !urls.every((url) => typeof url === 'string') ||
            !isMassAuditReport(report) || !(data['updatedAt'] instanceof Timestamp)) {
          return [];
        }
        return [{
          id: documento.id,
          kind,
          urls,
          automatic: data['automatic'] === true,
          report,
          nextPageToken: typeof data['nextPageToken'] === 'string' ? data['nextPageToken'] : null,
          auditedVideoIds: Array.isArray(data['auditedVideoIds'])
            ? data['auditedVideoIds'].filter((id): id is string => typeof id === 'string')
            : [],
          channelId: typeof data['channelId'] === 'string' ? data['channelId'] : null,
          updatedAt: data['updatedAt'],
        }];
      });
      if (!this.hasLoadedLatestMonitoredSource && this.monitoredSources.length) {
        this.verReporteGuardado(this.monitoredSources[0]);
      }
      this.changeDetector.markForCheck();
    }, (error) => {
      console.error('No se pudieron cargar las fuentes guardadas:', error);
      this.changeDetector.markForCheck();
    });
  }

  private iniciarListenersDeFirestore(): void {
    if (!this.unsubscribeSubscriptionListener) {
      this.unsubscribeSubscriptionListener = this.escucharEstadoSuscripcion();
    }
    this.sincronizarAccesoWatchdog();
    if (!this.unsubscribeAuditListener) {
      this.unsubscribeAuditListener = this.escucharErroresDeAuditoria();
    }
    if (!this.unsubscribeScansListener) {
      this.unsubscribeScansListener = this.escucharHistorialDeEscaneos();
    }
    if (!this.unsubscribeAlertsListener) {
      this.unsubscribeAlertsListener = this.escucharAlertas();
    }
    if (!this.unsubscribeScheduledAlertsListener) {
      this.unsubscribeScheduledAlertsListener = this.escucharAlertasProgramadas();
    }
    if (!this.unsubscribeContractsListener) {
      this.unsubscribeContractsListener = this.escucharContratos();
    }
    if (!this.unsubscribeMonitoredSourcesListener) {
      this.unsubscribeMonitoredSourcesListener = this.escucharFuentesMonitoreadas();
    }
  }

  private detenerListenersDeFirestore(): void {
    this.unsubscribePriceListener?.();
    this.unsubscribePriceListener = undefined;
    this.unsubscribeAuditListener?.();
    this.unsubscribeAuditListener = undefined;
    this.unsubscribeAlertsListener?.();
    this.unsubscribeAlertsListener = undefined;
    this.unsubscribeScheduledAlertsListener?.();
    this.unsubscribeScheduledAlertsListener = undefined;
    this.unsubscribeContractsListener?.();
    this.unsubscribeContractsListener = undefined;
    this.unsubscribeScansListener?.();
    this.unsubscribeScansListener = undefined;
    this.unsubscribeSubscriptionListener?.();
    this.unsubscribeSubscriptionListener = undefined;
    this.unsubscribeMonitoredSourcesListener?.();
    this.unsubscribeMonitoredSourcesListener = undefined;
    this.monitoredSources = [];
    this.hasLoadedLatestMonitoredSource = false;
    this.isSubscribed = false;
    this.subscribedPlan = 'free';
    this.previewPlan = null;
    this.previewPremiumOverride = null;
    this.isSubscribing = false;
    this.isStartingCheckout = false;
    this.startingCheckoutPlan = null;
    this.subscriptionError = '';
    this.priceWatchdogResults = [];
    this.alertas = [];
    this.alertasProgramadas = [];
    this.centroAlertasAbierto = false;
    this.centroAlertasError = '';
    this.brandDeals = [];
    this.auditLinkIssues.clear();
    this.auditErrors = [];
    this.enlacesCorrectos = 0;
    this.patrociniosVencen = 0;
    this.riesgoMulta = 0;
    this.brokenLinksCount = 0;
    this.legalInfractionsCount = 0;
    this.priceAlertsCount = 0;
    this.priceWatchSimulationMessage = '';
    this.legalDescription = '';
    this.legalDisclosureResult = null;
    this.legalAnalysisError = '';
    this.isAnalyzingLegal = false;
    this.massAuditReport = null;
    this.massAuditError = '';
    this.massAuditInput = '';
    this.massAuditAutomatic = false;
    this.contratosImportRows = [filaImportacionVacia(), filaImportacionVacia(), filaImportacionVacia()];
    this.mensajeContratos = '';
    this.importacionAbierta = false;
  }

  private escucharAlertasProgramadas(): Unsubscribe {
    const userId = this.usuarioActual?.uid;
    if (!userId) return () => {};
    return onSnapshot(collection(this.db, 'users', userId, 'alerts'), (snapshot) => {
      if (this.usuarioActual?.uid !== userId) return;
      this.centroAlertasError = '';
      this.alertasProgramadas = snapshot.docs.flatMap((documento) => {
        const data = documento.data({ serverTimestamps: 'estimate' });
        if (typeof data['mensaje'] !== 'string' || typeof data['leida'] !== 'boolean' ||
            !(data['createdAt'] instanceof Timestamp)) {
          console.error(`El aviso programado ${documento.id} tiene datos inválidos.`);
          return [];
        }
        return [{ id: documento.id, mensaje: data['mensaje'], leida: data['leida'], createdAt: data['createdAt'] }];
      }).sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
      this.changeDetector.markForCheck();
    }, (error) => {
      if (this.usuarioActual?.uid !== userId) return;
      console.error('No se pudieron cargar los avisos programados:', error);
      this.centroAlertasError = 'No se pudieron cargar tus avisos. Recarga la página para intentarlo de nuevo.';
      this.changeDetector.markForCheck();
    });
  }

  escucharAlertas(): Unsubscribe {
    const currentUserId = this.usuarioActual?.uid;
    if (!currentUserId) {
      this.alertas = [];
      return () => {};
    }

    this.alertasCargadas = false;
    this.alertasError = '';
    const alertasQuery = query(
      collection(this.db, 'alertas'),
      where('userId', '==', currentUserId),
    );

    return onSnapshot(
      alertasQuery,
      (snapshot) => {
        if (this.usuarioActual?.uid !== currentUserId) return;
        this.alertasCargadas = true;
        this.alertasError = '';
        this.alertas = snapshot.docs
          .flatMap((documento) => {
            const data = documento.data({ serverTimestamps: 'estimate' });
            if (
              data['userId'] !== currentUserId ||
              typeof data['tipo'] !== 'string' ||
              typeof data['mensaje'] !== 'string' ||
              typeof data['url'] !== 'string' ||
              typeof data['leida'] !== 'boolean' ||
              !(data['createdAt'] instanceof Timestamp)
            ) {
              console.error(`La alerta ${documento.id} tiene datos inválidos.`);
              return [];
            }
            return [{
              id: documento.id,
              userId: currentUserId,
              tipo: data['tipo'],
              mensaje: data['mensaje'],
              url: data['url'],
              leida: data['leida'],
              createdAt: data['createdAt'],
            }];
          })
          .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
        this.changeDetector.detectChanges();
      },
      (error) => {
        console.error('No se pudieron consultar las alertas del usuario:', error);
        if (this.usuarioActual?.uid !== currentUserId) return;
        this.alertasCargadas = false;
        this.alertasError = 'No se pudieron cargar tus alertas. Recarga la página para intentarlo de nuevo.';
        this.changeDetector.markForCheck();
      },
    );
  }

  async marcarAlertaLeida(id: string): Promise<void> {
    try {
      await updateDoc(doc(this.db, 'alertas', id), { leida: true });
    } catch (error: unknown) {
      console.error(`No se pudo marcar como leída la alerta ${id}:`, error);
    }
  }

  categoriaAlerta(tipo: string): 'precios' | 'contratos' | 'enlaces' | 'legal' | 'otra' {
    const normalized = tipo.toLowerCase();
    if (normalized.includes('price') || normalized.includes('precio')) return 'precios';
    if (normalized.includes('contract') || normalized.includes('brand_deal')) return 'contratos';
    if (normalized.includes('compliance') || normalized.includes('legal') || normalized.includes('disclosure')) return 'legal';
    if (normalized.includes('link') || normalized.includes('enlace')) return 'enlaces';
    return 'otra';
  }

  tituloAlerta(tipo: string): string {
    switch (this.categoriaAlerta(tipo)) {
      case 'precios': return 'Vigilante de Precios';
      case 'contratos': return '#2 Control de Patrocinios';
      case 'enlaces': return '#1 Análisis de video · Enlaces';
      case 'legal': return '#1 Análisis de video · Aviso legal';
      default: return 'Aviso para ti';
    }
  }

  estadoAuditoria(status: string): string {
    switch (status.toUpperCase()) {
      case 'PROCESADO': return 'Revisión terminada';
      case 'PROCESANDO': return 'Revisando tu video';
      case 'PENDIENTE':
      case 'PENDING': return 'Esperando revisión';
      case 'ERROR': return 'No se pudo completar la revisión';
      case 'MATCH': return 'Sin cambios';
      case 'CHANGED': return 'Hay cambios';
      case 'WARNING': return 'Necesita tu atención';
      default: return 'Estado por confirmar';
    }
  }

  async copiarPublicidad(): Promise<void> {
    try {
      await navigator.clipboard.writeText('#publicidad');
      this.copyDisclosureMessage = 'Copiado: #publicidad';
    } catch (error: unknown) {
      console.error('No se pudo copiar el aviso de publicidad:', error);
      this.copyDisclosureMessage = 'No se pudo copiar. Selecciona y copia #publicidad manualmente.';
    }
    this.changeDetector.markForCheck();
  }

  async eliminarAlerta(id: string): Promise<void> {
    const userId = this.usuarioActual?.uid;
    if (!userId || !this.alertas.some((alerta) => alerta.id === id && alerta.userId === userId)) {
      console.error(`No se puede eliminar la alerta ${id}: no pertenece a la sesión actual.`);
      window.alert('No se pudo eliminar la alerta. Verifica tu sesión.');
      return;
    }
    if (this.alertasEnEliminacion.has(id) || this.limpiandoAlertas) return;
    this.alertasEnEliminacion.add(id);
    try {
      await deleteDoc(doc(this.db, 'alertas', id));
    } catch (error: unknown) {
      console.error(`No se pudo eliminar la alerta ${id}:`, error);
      window.alert('No se pudo eliminar la alerta. Inténtalo de nuevo.');
    } finally {
      this.alertasEnEliminacion.delete(id);
      this.changeDetector.markForCheck();
    }
  }

  async limpiarAlertas(): Promise<void> {
    const userId = this.usuarioActual?.uid;
    if (!userId || this.limpiandoAlertas || this.alertasEnEliminacion.size > 0) return;
    const ids = this.alertas.filter((alerta) => alerta.userId === userId).map((alerta) => alerta.id);
    if (!ids.length || !window.confirm(`¿Eliminar las ${ids.length} alertas visibles de tu cuenta?`)) return;
    this.limpiandoAlertas = true;
    let fallidas = 0;
    try {
      for (const id of ids) {
        if (this.usuarioActual?.uid !== userId) {
          fallidas += 1;
          continue;
        }
        try {
          await deleteDoc(doc(this.db, 'alertas', id));
        } catch (error: unknown) {
          fallidas += 1;
          console.error(`No se pudo eliminar la alerta ${id}:`, error);
        }
      }
      if (fallidas) {
        window.alert(`No se pudieron eliminar ${fallidas} alertas. Inténtalo de nuevo.`);
      }
    } finally {
      this.limpiandoAlertas = false;
      this.changeDetector.markForCheck();
    }
  }

  escucharContratos(): Unsubscribe {
    const currentUserId = this.usuarioActual?.uid;
    if (!currentUserId) {
      this.brandDeals = [];
      return () => {};
    }

    const contractsQuery = query(
      collection(this.db, 'contracts'),
      where('userId', '==', currentUserId),
    );

    return onSnapshot(
      contractsQuery,
      (snapshot) => {
        this.brandDeals = snapshot.docs
          .flatMap((documento) => {
            const data = documento.data();
            if (
              data['userId'] !== currentUserId ||
              typeof data['brandName'] !== 'string' ||
              typeof data['campaignName'] !== 'string' ||
              typeof data['amount'] !== 'number' ||
              !(data['startDate'] instanceof Timestamp) ||
              !(data['endDate'] instanceof Timestamp) ||
              typeof data['linkOrNote'] !== 'string' ||
              !['active', 'pending', 'expired', 'completed'].includes(
                String(data['status']),
              )
            ) {
              console.error(`El contrato ${documento.id} tiene datos inválidos.`);
              return [];
            }
            return [{
              id: documento.id,
              brandName: data['brandName'],
              campaignName: data['campaignName'],
              amount: data['amount'],
              startDate: data['startDate'],
              endDate: data['endDate'],
              linkOrNote: data['linkOrNote'],
              status: data['status'] as BrandDeal['status'],
              enlaceSigueActivo: data['enlaceSigueActivo'] === true,
              videoUrl: typeof data['videoUrl'] === 'string' ? data['videoUrl'] : null,
            }];
          })
          .sort((a, b) => a.endDate.toMillis() - b.endDate.toMillis());
        this.changeDetector.detectChanges();
      },
      (error) => {
        console.error('No se pudieron consultar los contratos del usuario:', error);
      },
    );
  }

  async crearContrato(): Promise<void> {
    this.wakeBackendServer();
    if (!this.usuarioActual?.uid) {
      this.brandDealError = 'Inicia sesión antes de registrar un contrato.';
      return;
    }

    const brandName = this.brandName.trim();
    const videoUrl = this.brandDealVideoUrl.trim();
    const startDate = new Date(`${this.brandDealStartDate}T00:00:00`);
    const endDate = new Date(`${this.brandDealEndDate}T23:59:59.999`);
    try {
      const parsed = new URL(videoUrl);
      if (
        !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        parsed.pathname === '/'
      ) {
        throw new Error('URL inválida');
      }
      const host = parsed.hostname.toLowerCase();
      if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
        const validWatch = parsed.pathname === '/watch' &&
          /^[\w-]{11}$/.test(parsed.searchParams.get('v') ?? '');
        const validVideoPath = /^\/(?:shorts|embed|live)\/[\w-]{11}\/?$/.test(parsed.pathname);
        if (!validWatch && !validVideoPath) throw new Error('URL de video inválida');
      }
      if (host === 'youtu.be' && !/^\/[\w-]{11}\/?$/.test(parsed.pathname)) {
        throw new Error('URL de video inválida');
      }
    } catch {
      this.brandDealError = 'Pega el enlace completo de un video válido (HTTP o HTTPS), no solo la portada.';
      return;
    }
    if (
      !brandName ||
      this.brandDealAmount === null ||
      !Number.isFinite(this.brandDealAmount) ||
      this.brandDealAmount < 0 ||
      !this.brandDealStartDate ||
      !this.brandDealEndDate ||
      Number.isNaN(startDate.getTime()) ||
      Number.isNaN(endDate.getTime())
    ) {
      this.brandDealError = 'Completa los campos obligatorios y verifica las fechas y el monto.';
      return;
    }
    if (endDate < startDate) {
      this.brandDealError = 'La fecha de vencimiento debe ser igual o posterior a la fecha de inicio.';
      return;
    }

    this.brandDealError = '';
    try {
      await this.guardarContratos([{
        brandName, amount: this.brandDealAmount, startDate: this.brandDealStartDate,
        endDate: this.brandDealEndDate, videoUrl,
      }], false);
      this.brandName = '';
      this.brandDealAmount = null;
      this.brandDealEndDate = '';
      this.brandDealVideoUrl = '';
      this.changeDetector.markForCheck();
    } catch (error: unknown) {
      const details = getErrorDetails(error);
      console.error(`No se pudo guardar el contrato (${details}):`, error);
      this.brandDealError = `No se pudo guardar el contrato: ${details}`;
      this.changeDetector.markForCheck();
    }
  }

  private async guardarContratos(contracts: ContractInput[], bulk: boolean): Promise<void> {
    const user = this.usuarioActual;
    if (!user) throw new Error('Inicia sesión antes de guardar contratos.');
    if (this.guardandoContratos) throw new Error('Espera a que termine el guardado anterior.');
    if (this.contratosActivos + contracts.length > this.limiteContratosActivos) {
      throw new Error(`Tu plan permite hasta ${this.limiteContratosActivos} contratos activos.`);
    }
    this.guardandoContratos = true;
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/contracts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contracts, bulk }),
      });
      if (!response.ok) throw new Error(await getApiResponseError(response));
    } finally {
      this.guardandoContratos = false;
      this.changeDetector.markForCheck();
    }
  }

  async leerArchivoContratos(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (!/\.(csv|txt)$/i.test(file.name) || file.size > 64 * 1024) {
        throw new Error('Elige un archivo CSV o TXT de hasta 64 KB.');
      }
      this.cargarFilasImportacion(await file.text());
      this.brandDealError = '';
    } catch (error: unknown) {
      console.error('No se pudo leer el archivo de contratos:', error);
      this.brandDealError = getErrorDetails(error);
    } finally {
      input.value = '';
      this.changeDetector.markForCheck();
    }
  }

  agregarFilaImportacion(): void {
    this.contratosImportRows.push(filaImportacionVacia());
  }

  quitarFilaImportacion(index: number): void {
    if (this.contratosImportRows.length <= 1) return;
    this.contratosImportRows.splice(index, 1);
  }

  async pegarDesdeExcel(): Promise<void> {
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error('Tu navegador no permite leer el portapapeles. Sube un archivo o completa las filas.');
      }
      const text = await navigator.clipboard.readText();
      if (!text.trim()) throw new Error('Copia primero las filas de tu hoja de cálculo.');
      this.cargarFilasImportacion(text);
      this.brandDealError = '';
    } catch (error: unknown) {
      console.error('No se pudieron pegar las filas de contratos:', error);
      this.brandDealError = error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'No pudimos acceder al portapapeles. Permite el acceso o sube un archivo CSV o TXT.'
        : getErrorDetails(error);
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  private cargarFilasImportacion(text: string): void {
    if (text.length > 64 * 1024) throw new Error('Pega contratos de hasta 64 KB.');
    const parsedRows = separarFilasImportacion(text);
    if (parsedRows[0]?.[0]?.toLowerCase() === 'marca' && parsedRows[0]?.[1]?.toLowerCase() === 'monto') {
      parsedRows.shift();
    }
    if (!parsedRows.length) throw new Error('No encontramos filas de contratos para cargar.');
    if (parsedRows.some((row) => row.length !== 5)) {
      throw new Error('Cada fila debe tener Marca, Monto, Inicio, Vencimiento y Link del video.');
    }
    const rows = parsedRows.map(([brandName, amount, startDate, endDate, videoUrl]) => ({
      brandName: textoSeguroContrato(brandName),
      amount: textoSeguroContrato(amount),
      startDate: textoSeguroContrato(startDate),
      endDate: textoSeguroContrato(endDate),
      videoUrl: textoSeguroContrato(videoUrl),
    }));
    this.contratosImportRows = [
      ...rows,
      ...Array.from({ length: Math.max(0, 3 - rows.length) }, filaImportacionVacia),
    ];
  }

  descargarPlantillaContratos(): void {
    const blob = new Blob(['Marca,Monto,Inicio,Vencimiento,URL\r\nEjemplo,1000,2026-01-01,2026-02-01,https://youtu.be/abcdefghijk\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    try {
      link.href = url;
      link.download = 'plantilla-contratos.csv';
      document.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      URL.revokeObjectURL(url);
    }
  }

  async importarContratos(): Promise<void> {
    this.brandDealError = '';
    this.mensajeContratos = '';
    try {
      if (this.displayedPlan === 'free') throw new Error('La importación masiva está disponible en los planes Creador y Pro.');
      const contracts: ContractInput[] = [];
      for (const [index, row] of this.contratosImportRows.entries()) {
        const brandName = textoSeguroContrato(row.brandName);
        const amountText = textoSeguroContrato(row.amount);
        const startDate = textoSeguroContrato(row.startDate);
        const endDate = textoSeguroContrato(row.endDate);
        const videoUrl = textoSeguroContrato(row.videoUrl);
        const values = [brandName, amountText, startDate, endDate, videoUrl];
        if (values.every((value) => !value)) continue;
        const amount = Number(amountText);
        const isValidDate = (value: string) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
          const date = new Date(`${value}T00:00:00.000Z`);
          return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
        };
        if (!brandName || !amountText || !Number.isFinite(amount) || amount < 0 ||
            !isValidDate(startDate) || !isValidDate(endDate) || !plataformaVideo(videoUrl)) {
          throw new Error(`Completa y revisa las cinco casillas de la fila ${index + 1}.`);
        }
        contracts.push({ brandName, amount, startDate, endDate, videoUrl });
      }
      if (!contracts.length) throw new Error('Agrega al menos un contrato.');
      await this.guardarContratos(contracts, true);
      this.mensajeContratos = `Se guardaron ${contracts.length} contratos.`;
      this.contratosImportRows = [filaImportacionVacia(), filaImportacionVacia(), filaImportacionVacia()];
    } catch (error: unknown) {
      console.error('No se pudieron importar los contratos:', error);
      this.brandDealError = getErrorDetails(error);
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  async marcarContratoCumplido(id: string): Promise<void> {
    if (!window.confirm('Confirma que ya quitaste el enlace de tu video.')) return;
    try {
      await updateDoc(doc(this.db, 'contracts', id), {
        status: 'completed',
        completedAt: Timestamp.now(),
      });
    } catch (error: unknown) {
      console.error(`No se pudo marcar como cumplido el contrato ${id}:`, error);
      window.alert('No se pudo actualizar el contrato. Inténtalo de nuevo.');
    }
  }

  async revisarContratoAhora(id: string): Promise<void> {
    const user = this.usuarioActual;
    if (!user || this.contratosEnRevision.has(id)) return;
    this.wakeBackendServer();
    this.contratosEnRevision.add(id);
    this.mensajeRevisionContrato = '';
    this.errorRevisionContrato = '';
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/contracts/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) throw new Error(await getApiResponseError(response));
      this.mensajeRevisionContrato = 'Revisión solicitada. El resultado aparecerá cuando termine el análisis.';
    } catch (error: unknown) {
      console.error(`No se pudo solicitar la revisión del contrato ${id}:`, error);
      this.errorRevisionContrato = `No se pudo solicitar la revisión: ${getErrorDetails(error)}`;
    } finally {
      this.contratosEnRevision.delete(id);
      this.changeDetector.markForCheck();
    }
  }

  estadoContrato(contract: BrandDeal): 'vigente' | 'vencido' | 'cumplido' {
    if (contract.status === 'completed') return 'cumplido';
    return contract.status === 'expired' || contract.endDate.toMillis() < Date.now()
      ? 'vencido'
      : 'vigente';
  }

  enlaceYouTubeStudio(videoUrl: string | null | undefined): string | null {
    if (!videoUrl) return null;
    try {
      const url = new URL(videoUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      const host = url.hostname.toLowerCase();
      let videoId: string | null = null;
      if (host === 'youtu.be') {
        videoId = /^\/([\w-]{11})\/?$/.exec(url.pathname)?.[1] ?? null;
      } else if (/^(?:(?:www|m)\.)?youtube\.com$/.test(host)) {
        videoId = url.pathname === '/watch'
          ? url.searchParams.get('v')
          : /^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/.exec(url.pathname)?.[1] ?? null;
      }
      return videoId && /^[\w-]{11}$/.test(videoId)
        ? `https://studio.youtube.com/video/${videoId}/edit`
        : null;
    } catch {
      return null;
    }
  }

  async eliminarContrato(id: string): Promise<void> {
    if (!window.confirm('¿Eliminar este contrato de marca?')) {
      return;
    }
    try {
      await deleteDoc(doc(this.db, 'contracts', id));
    } catch (error: unknown) {
      console.error(`No se pudo eliminar el contrato ${id}:`, error);
      window.alert('No se pudo eliminar el contrato. Inténtalo de nuevo.');
    }
  }

  private escucharEstadoSuscripcion(): Unsubscribe {
    const userId = this.usuarioActual?.uid;
    if (!userId) {
      this.isSubscribed = false;
      return () => {};
    }

    return onSnapshot(
      doc(this.db, 'users', userId),
      (snapshot) => {
        const subscription = snapshot.exists() ? snapshot.data() : {};
        const isSubscribed =
          subscription['subscriptionStatus'] !== 'canceled' &&
          subscription['subscriptionStatus'] !== 'past_due' &&
          (subscription['isPremium'] === true || subscription['subscriptionStatus'] === 'active');
        this.isSubscribed = isSubscribed;
        this.subscribedPlan = isSubscribed ? subscription['plan'] === 'pro' ? 'pro' : 'creator' : 'free';
        this.sincronizarAccesoWatchdog();
        this.changeDetector.detectChanges();
      },
      (error) => {
        this.isSubscribed = false;
        this.subscribedPlan = 'free';
        console.error('No se pudo consultar el estado de la suscripción:', error);
        this.sincronizarAccesoWatchdog();
        this.changeDetector.detectChanges();
      },
    );
  }

  private sincronizarAccesoWatchdog(): void {
    if (this.hasPremiumAccess && !this.unsubscribePriceListener) {
      this.unsubscribePriceListener = this.escucharPreciosEnTiempoReal();
    } else if (!this.hasPremiumAccess && this.unsubscribePriceListener) {
      this.unsubscribePriceListener();
      this.unsubscribePriceListener = undefined;
      this.priceWatchdogResults = [];
    }
  }

  escucharPreciosEnTiempoReal(): Unsubscribe {
    const userId = this.usuarioActual?.uid;
    if (!userId) {
      this.priceWatchdogResults = [];
      return () => {};
    }

    const preciosQuery = query(
      collection(this.db, 'solicitudes_precios'),
      where('userId', '==', userId),
      orderBy('fecha', 'desc'),
    );

    return onSnapshot(preciosQuery, (snapshot) => {
      this.priceWatchdogResults = snapshot.docs.flatMap((documento) => {
        const data = documento.data();
        if (data['userId'] !== userId) {
          return [];
        }
        if (typeof data['urlVideo'] !== 'string') {
          console.error(`La solicitud de precio ${documento.id} no tiene una URL válida.`);
          return [];
        }

        const history = Array.isArray(data['historialPrecios'])
          ? data['historialPrecios'].flatMap((entry: unknown) => {
              if (entry === null || typeof entry !== 'object') {
                return [];
              }
              const measurement = entry as Record<string, unknown>;
              const dateValue = measurement['fecha'];
              const date =
                dateValue instanceof Timestamp
                  ? dateValue.toDate()
                  : dateValue instanceof Date
                    ? dateValue
                    : typeof dateValue === 'string'
                      ? new Date(dateValue)
                      : null;
              if (
                typeof measurement['precio'] !== 'number' ||
                !Number.isFinite(measurement['precio']) ||
                !date ||
                Number.isNaN(date.getTime()) ||
                typeof measurement['tienda'] !== 'string'
              ) {
                return [];
              }
              return [{
                precio: measurement['precio'],
                fecha: date,
                tienda: measurement['tienda'],
              }];
            })
          : [];

        return [
          {
            ...data,
            id: documento.id,
            userId,
            urlVideo: data['urlVideo'],
            historialPrecios: history.slice(-20),
          },
        ];
      });
      this.changeDetector.detectChanges();
    });
  }

  escucharErroresDeAuditoria(): Unsubscribe {
    const currentUserId = this.usuarioActual?.uid;
    if (!currentUserId) {
      this.auditErrors = [];
      return () => {};
    }

    const monitoresQuery = query(
      collection(this.db, 'monitores'),
      where('userId', '==', currentUserId),
    );
    const auditoriasQuery = query(
      collection(this.db, 'solicitudes_auditoria'),
      where('userId', '==', currentUserId),
      orderBy('fecha', 'desc'),
    );

    let monitorCards: typeof this.auditErrors = [];
    let legacyCards: typeof this.auditErrors = [];
    const updateCards = (): void => {
      const currentUserId = this.usuarioActual?.uid;
      const userCards = [...monitorCards, ...legacyCards].filter(
        (card) => card.userId === currentUserId,
      );
      this.auditErrors = userCards;
      const counters = userCards.reduce(
        (totals, card) => {
          const status = card.status.toUpperCase();
          if (status === 'PENDIENTE' || status === 'PROCESANDO') {
            return totals;
          }

          if (status === 'WARNING') {
            totals.patrociniosVencen += 1;
          }

          if (
            status === 'ERROR' ||
            card.resultadoLegal === 'RIESGO' ||
            (typeof card.enlacesRotos === 'number' && card.enlacesRotos > 0) ||
            (typeof card.enlacesAgotados === 'number' && card.enlacesAgotados > 0)
          ) {
            totals.riesgoMulta += 1;
          } else if (
            status === 'PROCESADO' &&
            card.resultadoLegal === 'SEGURO' &&
            card.enlacesRotos === 0 &&
            (card.enlacesAgotados ?? 0) === 0
          ) {
            totals.enlacesCorrectos += 1;
          }
          return totals;
        },
        { enlacesCorrectos: 0, patrociniosVencen: 0, riesgoMulta: 0 },
      );
      this.enlacesCorrectos = counters.enlacesCorrectos;
      this.patrociniosVencen = counters.patrociniosVencen;
      this.riesgoMulta = counters.riesgoMulta;
      this.changeDetector.detectChanges();
    };
    const unsubscribeMonitors = onSnapshot(monitoresQuery, (snapshot) => {
      monitorCards = snapshot.docs.flatMap((documento) => {
        const data = documento.data();
        if (
          data['tipo'] !== 'linkAuditor' ||
          typeof data['userId'] !== 'string' ||
          data['userId'] !== this.usuarioActual?.uid
        ) {
          return [];
        }

        const status =
          typeof data['status'] === 'string' ? data['status'].toUpperCase() : 'DESCONOCIDO';
        return [
          {
            id: documento.id,
            collectionName: 'monitores' as const,
            urlVideo: typeof data['url'] === 'string' ? data['url'] : 'URL no disponible',
            errorMessage:
              typeof data['mensajeError'] === 'string'
                ? data['mensajeError']
                : typeof data['errorMessage'] === 'string'
                  ? data['errorMessage']
                  : typeof data['warningMessage'] === 'string'
                    ? data['warningMessage']
                    : status === 'PENDIENTE'
                      ? 'La auditoría está en espera de procesamiento.'
                      : status === 'PROCESANDO'
                        ? 'La auditoría está en proceso.'
                        : status === 'PROCESADO'
                          ? 'La auditoría se procesó correctamente.'
                          : 'No hay detalles adicionales para esta auditoría.',
            status,
            plataforma: this.obtenerPlataformaAuditoria(data['plataforma']),
            userId: data['userId'],
            enlacesTotales:
              typeof data['enlacesTotales'] === 'number' ? data['enlacesTotales'] : undefined,
            enlacesRotos:
              typeof data['enlacesRotos'] === 'number' ? data['enlacesRotos'] : undefined,
            enlacesAgotados:
              typeof data['enlacesAgotados'] === 'number'
                ? data['enlacesAgotados']
                : undefined,
            resultadoLegal:
              typeof data['resultadoLegal'] === 'string' ? data['resultadoLegal'] : undefined,
            nivelRiesgo:
              typeof data['nivelRiesgo'] === 'string' ? data['nivelRiesgo'] : undefined,
            mensajeLegal:
              typeof data['mensajeLegal'] === 'string' ? data['mensajeLegal'] : undefined,
            sugerenciaLegal:
              typeof data['sugerenciaLegal'] === 'string' ? data['sugerenciaLegal'] : undefined,
            reportId: typeof data['reportId'] === 'string' ? data['reportId'] : undefined,
          },
        ];
      });
      updateCards();
    });
    const unsubscribeLegacy = onSnapshot(auditoriasQuery, (snapshot) => {
      legacyCards = snapshot.docs.flatMap((documento) => {
        const data = documento.data();
        if (typeof data['userId'] !== 'string' || data['userId'] !== this.usuarioActual?.uid) {
          return [];
        }

        const status =
          typeof data['status'] === 'string' ? data['status'].toUpperCase() : 'DESCONOCIDO';
        return [
          {
            id: documento.id,
            collectionName: 'solicitudes_auditoria' as const,
            urlVideo: typeof data['urlVideo'] === 'string' ? data['urlVideo'] : 'URL no disponible',
            errorMessage:
              typeof data['mensajeError'] === 'string'
                ? data['mensajeError']
                : typeof data['errorMessage'] === 'string'
                  ? data['errorMessage']
                  : status === 'PENDING' || status === 'PENDIENTE'
                    ? 'La auditoría está en espera de procesamiento.'
                    : status === 'PROCESANDO'
                      ? 'La auditoría está en proceso.'
                      : status === 'PROCESADO'
                        ? 'La auditoría se procesó correctamente.'
                        : 'No hay detalles adicionales para esta auditoría.',
            status,
            plataforma: this.obtenerPlataformaAuditoria(data['plataforma']),
            userId: data['userId'],
            enlacesTotales:
              typeof data['enlacesTotales'] === 'number' ? data['enlacesTotales'] : undefined,
            enlacesRotos:
              typeof data['enlacesRotos'] === 'number' ? data['enlacesRotos'] : undefined,
            enlacesAgotados:
              typeof data['enlacesAgotados'] === 'number'
                ? data['enlacesAgotados']
                : undefined,
            resultadoLegal:
              typeof data['resultadoLegal'] === 'string' ? data['resultadoLegal'] : undefined,
            nivelRiesgo:
              typeof data['nivelRiesgo'] === 'string' ? data['nivelRiesgo'] : undefined,
            mensajeLegal:
              typeof data['mensajeLegal'] === 'string' ? data['mensajeLegal'] : undefined,
            sugerenciaLegal:
              typeof data['sugerenciaLegal'] === 'string' ? data['sugerenciaLegal'] : undefined,
            reportId: typeof data['reportId'] === 'string' ? data['reportId'] : undefined,
          },
        ];
      });
      updateCards();
    });

    return () => {
      unsubscribeMonitors();
      unsubscribeLegacy();
    };
  }

  escucharHistorialDeEscaneos(): Unsubscribe {
    const currentUserId = this.usuarioActual?.uid;
    if (!currentUserId) {
      this.updateDashboardMetrics([]);
      return () => {};
    }

    const scansQuery = query(
      collection(this.db, 'scans_history'),
      where('userId', '==', currentUserId),
    );

    return onSnapshot(
      scansQuery,
      (snapshot) => {
        if (this.usuarioActual?.uid !== currentUserId) return;
        const issues = new Map<string, AuditLinkIssue[]>();
        for (const document of snapshot.docs) {
          const data = document.data();
          if (data['userId'] !== currentUserId || !Array.isArray(data['links'])) continue;
          issues.set(document.id, data['links'].flatMap((link: unknown): AuditLinkIssue[] => {
            if (link === null || typeof link !== 'object') return [];
            const value = link as Record<string, unknown>;
            if (typeof value['url'] !== 'string') return [];
            if (value['isOutOfStock'] === true || value['status'] === 'agotado') {
              return [{ url: value['url'], status: 'agotado' }];
            }
            return value['status'] === 'roto' ? [{ url: value['url'], status: 'roto' }] : [];
          }));
        }
        this.auditLinkIssues = issues;
        this.updateDashboardMetrics(snapshot.docs.map((documento) => documento.data()));
      },
      (error) => {
        console.error('No se pudo escuchar el historial de escaneos:', error);
      },
    );
  }

  updateDashboardMetrics(scans: any[]): void {
    const currentUserId = this.usuarioActual?.uid;
    const userScans = currentUserId ? scans.filter((scan) => scan?.userId === currentUserId) : [];

    this.brokenLinksCount = userScans.reduce((total, scan) => {
      const links = Array.isArray(scan?.links) ? scan.links : null;
      if (links) {
        return (
          total +
          links.filter((link: any) => {
            const status = String(link?.status ?? link?.statusCode ?? '').toLowerCase();
            return status === '404' || status === 'roto' || status === 'broken';
          }).length
        );
      }

      const brokenLinks = Number(scan?.brokenLinks);
      return total + (Number.isFinite(brokenLinks) && brokenLinks > 0 ? brokenLinks : 0);
    }, 0);
    this.legalInfractionsCount = userScans.filter(
      (scan) =>
        scan?.legalRisk === true ||
        scan?.resultadoLegal === 'RIESGO' ||
        scan?.legalInfraction === true,
    ).length;
    this.priceAlertsCount = userScans.filter((scan) => scan?.triggerPriceAlert === true).length;
    this.changeDetector.detectChanges();
  }

  async initiateSubscription(plan: 'creator' | 'pro' = 'creator'): Promise<void> {
    const user = this.usuarioActual;
    if (!user) {
      this.subscriptionError = 'Inicia sesión antes de suscribirte a un plan.';
      this.changeDetector.markForCheck();
      this.changeDetector.detectChanges();
      return;
    }
    if (this.isStartingCheckout || this.isSubscribing) {
      return;
    }

    this.isSubscribing = true;
    this.isStartingCheckout = true;
    this.startingCheckoutPlan = plan;
    this.subscriptionError = '';
    this.changeDetector.markForCheck();
    this.changeDetector.detectChanges();

    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), CHECKOUT_REQUEST_TIMEOUT_MS);

    try {
      const idToken = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/stripe/create-checkout-session`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ plan }),
        signal: abortController.signal,
      });
      if (!response.ok) {
        let errorMessage: string | undefined;
        if (response.headers.get('content-type')?.includes('application/json')) {
          const errorBody: unknown = await response.json().catch(() => null);
          if (
            errorBody !== null &&
            typeof errorBody === 'object' &&
            'error' in errorBody &&
            typeof errorBody.error === 'string'
          ) {
            errorMessage = errorBody.error;
          }
        }
        if (!errorMessage && (response.status === 502 || response.status === 503 || response.status === 504)) {
          throw new Error(
            'El servidor de pagos está despertando o temporalmente ocupado. Inténtalo de nuevo en unos segundos.',
          );
        }
        throw new Error(
          errorMessage ?? `El servicio de pago respondió con HTTP ${response.status}.`,
        );
      }

      const result: unknown = await response.json().catch(() => null);
      if (
        result === null ||
        typeof result !== 'object' ||
        !('url' in result) ||
        typeof result.url !== 'string'
      ) {
        throw new Error('El servicio de pago no devolvió una URL de Checkout válida.');
      }

      const checkoutUrl = new URL(result.url);
      if (
        checkoutUrl.protocol !== 'https:' &&
        !(checkoutUrl.protocol === 'http:' && checkoutUrl.hostname === 'localhost')
      ) {
        throw new Error('La URL de Checkout debe usar HTTPS o localhost para desarrollo.');
      }

      window.location.href = checkoutUrl.toString();
    } catch (error: unknown) {
      console.error('No se pudo iniciar la suscripción Premium:', error);
      const isTimeout =
        error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      const isNetworkFailure =
        error instanceof Error &&
        /^(Failed to fetch|Load failed|NetworkError)/i.test(error.message);

      if (isTimeout) {
        this.subscriptionError =
          'El servidor de pagos tardó demasiado en responder (puede estar despertando). Inténtalo de nuevo en unos segundos.';
      } else if (isNetworkFailure) {
        this.subscriptionError =
          `No pudimos conectar con el servidor de pagos. Detalle: ${this.apiBaseUrl}/api/stripe/create-checkout-session. Verifica CORS, el estado del servidor API o tu conexión e inténtalo de nuevo.`;
      } else {
        this.subscriptionError =
          error instanceof Error && error.message
            ? `No pudimos iniciar el pago: ${error.message}`
            : 'No pudimos iniciar el pago. Inténtalo de nuevo en unos segundos.';
      }
      this.changeDetector.markForCheck();
      this.changeDetector.detectChanges();
    } finally {
      clearTimeout(timeoutId);
      this.isSubscribing = false;
      this.isStartingCheckout = false;
      this.startingCheckoutPlan = null;
      this.changeDetector.markForCheck();
      this.changeDetector.detectChanges();
    }
  }

  esErrorDeLecturaDePrecio(card: PriceWatchdogCard): boolean {
    const message = card.mensajeSemaforo ?? '';
    return (
      /no se pudo extraer el precio|captcha|bloque/i.test(message) &&
      !/\b404\b|no encontrad|not found|roto/i.test(message)
    );
  }

  esReintentoPorBloqueo(card: PriceWatchdogCard): boolean {
    return card.resultadoSemaforo === 'error' &&
      card['status'] === 'activo' &&
      (card['proximoChequeo'] instanceof Timestamp || card['proximoChequeo'] instanceof Date) &&
      /captcha|bloque|limit[oó] la lectura/i.test(card.mensajeSemaforo ?? '') &&
      !/\b404\b|no encontrad|not found|roto/i.test(card.mensajeSemaforo ?? '');
  }

  async eliminarTarjeta(id: string): Promise<void> {
    if (!window.confirm('¿Estás seguro de que deseas eliminar este monitoreo?')) {
      return;
    }

    const auditCard = this.auditErrors.find((error) => error.id === id);
    const isPriceCard = this.priceWatchdogResults.some((card) => card.id === id);
    const collectionName =
      !isPriceCard && auditCard ? auditCard.collectionName : 'solicitudes_precios';

    this.deletingCardIds.add(id);
    try {
      await new Promise((resolve) => setTimeout(resolve, PRICE_CARD_EXIT_TRANSITION_MS));
      try {
        await deleteDoc(doc(this.db, collectionName, id));
      } catch (firestoreError: unknown) {
        if (collectionName !== 'solicitudes_precios') {
          throw firestoreError;
        }
        console.warn(
          `Firestore rechazó eliminar ${id}; se reintenta con la API:`,
          firestoreError,
        );
        await this.eliminarMonitoreoPrecioPorApi(id);
      }
      if (collectionName === 'solicitudes_precios') {
        this.priceWatchdogResults = this.priceWatchdogResults.filter((card) => card.id !== id);
      }
    } catch (error: unknown) {
      console.error(`No se pudo eliminar la tarjeta ${id}:`, error);
      window.alert('No se pudo eliminar la tarjeta. Inténtalo de nuevo.');
    } finally {
      this.deletingCardIds.delete(id);
      this.changeDetector.markForCheck();
    }
  }

  private async eliminarMonitoreoPrecioPorApi(id: string): Promise<void> {
    const user = this.usuarioActual;
    if (!user) {
      throw new Error('La sesión de usuario ya no está disponible.');
    }
    const idToken = await user.getIdToken();
    const response = await fetch(
      `${this.apiBaseUrl}/api/price-watchdog/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      },
    );
    if (!response.ok) {
      throw new Error(await getApiResponseError(response));
    }
  }

  async enviarPrecioAlBot(): Promise<void> {
    if (this.watchdogUrl && this.watchdogExpectedPrice !== null) {
      const userId = this.usuarioActual?.uid;
      if (!userId) {
        console.error('No se puede crear una solicitud de precio sin una sesión autenticada.');
        window.alert('Inicia sesión antes de activar un monitoreo de precio.');
        return;
      }

      if (!this.hasPremiumAccess) {
        if (this.previewPremiumOverride === true) {
          const samplePrice = Number(this.watchdogExpectedPrice);
          const previewCard: PriceWatchdogCard = {
            id: 'preview-price-watchdog',
            userId,
            urlVideo: this.watchdogUrl,
            precioEsperado: samplePrice,
            precioReal: samplePrice,
            precioAnterior: samplePrice,
            tendenciaPrecio: 'ESTABLE',
            historialPrecios: [
              {
                precio: samplePrice,
                fecha: new Date(),
                tienda: this.watchdogPlatform,
              },
            ],
            resultadoSemaforo: 'match',
            mensajeSemaforo: 'Vista de ejemplo: el precio se mantiene estable.',
            isPreviewSimulation: true,
          };
          this.priceWatchdogResults = [
            previewCard,
            ...this.priceWatchdogResults.filter((card) => !card.isPreviewSimulation),
          ];
          this.priceWatchSimulationMessage =
            'Simulación Premium: se muestra una tarjeta de ejemplo solo en esta sesión. No se creó un monitoreo real.';
          this.watchdogUrl = '';
          this.watchdogExpectedPrice = null;
          this.changeDetector.detectChanges();
          return;
        }

        window.alert('Necesitas una suscripción Premium activa para vigilar precios.');
        return;
      }

      try {
        console.log('Enviando datos al Price Watchdog de Firebase...');
        this.priceWatchSimulationMessage = '';
        const user = this.usuarioActual;
        if (!user) {
          throw new Error('La sesión de usuario ya no está disponible.');
        }
        const idToken = await user.getIdToken();
        const response = await fetch(`${this.apiBaseUrl}/api/price-watchdog`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            url: this.watchdogUrl,
            expectedPrice: Number(this.watchdogExpectedPrice),
            store: this.watchdogPlatform,
          }),
        });
        if (!response.ok) {
          throw new Error(await getApiResponseError(response));
        }
        const payload: unknown = await response.json();
        if (
          payload === null ||
          typeof payload !== 'object' ||
          !('id' in payload) ||
          typeof payload.id !== 'string' ||
          !('status' in payload) ||
          payload.status !== 'activo'
        ) {
          throw new Error('El servidor no confirmó el primer escaneo de precio.');
        }

        const expectedPrice = Number(this.watchdogExpectedPrice);
        const currentPrice =
          'precioReal' in payload && typeof payload.precioReal === 'number'
            ? payload.precioReal
            : undefined;
        const semaphore =
          'resultadoSemaforo' in payload &&
          (payload.resultadoSemaforo === 'match' ||
            payload.resultadoSemaforo === 'changed' ||
            payload.resultadoSemaforo === 'error')
            ? payload.resultadoSemaforo
            : undefined;
        const message =
          'mensajeSemaforo' in payload && typeof payload.mensajeSemaforo === 'string'
            ? payload.mensajeSemaforo
            : undefined;
        this.priceWatchdogResults = [
          {
            id: payload.id,
            userId,
            urlVideo: this.watchdogUrl,
            precioEsperado: expectedPrice,
            ...(currentPrice !== undefined ? { precioReal: currentPrice } : {}),
            historialPrecios: [],
            ...(semaphore ? { resultadoSemaforo: semaphore } : {}),
            ...(message ? { mensajeSemaforo: message } : {}),
          },
          ...this.priceWatchdogResults.filter((card) => card.id !== payload.id),
        ];

        this.watchdogUrl = '';
        this.watchdogExpectedPrice = null;
        this.changeDetector.markForCheck();
        if (semaphore === 'error') {
          alert(
            `El monitoreo quedó activo, pero el primer escaneo no pudo obtener el precio: ${message ?? 'revisa el enlace del producto.'}`,
          );
        } else {
          alert('¡Monitoreo de precio activado y primer escaneo completado!');
        }
      } catch (error: unknown) {
        const details = getErrorDetails(error);
        console.error(`Error al iniciar el escaneo de precio (${details}):`, error);
        alert(`No se pudo guardar la tarea: ${details}`);
      }
    }
  }

  async analizarCumplimientoLegal(): Promise<void> {
    const user = this.usuarioActual;
    const description = this.legalDescription.trim();
    this.legalAnalysisError = '';
    this.legalDisclosureResult = null;

    if (!user) {
      this.legalAnalysisError = 'Inicia sesión antes de analizar el cumplimiento legal.';
      return;
    }
    if (!description) {
      this.legalAnalysisError = 'Pega la descripción o mención comercial que deseas analizar.';
      return;
    }
    if (this.isAnalyzingLegal) {
      return;
    }

    this.isAnalyzingLegal = true;
    this.changeDetector.markForCheck();
    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), LEGAL_ANALYSIS_TIMEOUT_MS);
    try {
      const idToken = await user.getIdToken();
      const response = await fetch(`${this.apiBaseUrl}/api/disclosures/analyze`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ description }),
        signal: abortController.signal,
      });

      const responseBody: unknown = await response.json();
      if (!response.ok) {
        const errorMessage =
          responseBody !== null &&
          typeof responseBody === 'object' &&
          'error' in responseBody &&
          typeof responseBody.error === 'string'
            ? responseBody.error
            : `El servicio de análisis respondió con HTTP ${response.status}.`;
        throw new Error(errorMessage);
      }
      if (
        responseBody === null ||
        typeof responseBody !== 'object' ||
        !('legalRisk' in responseBody) ||
        typeof responseBody.legalRisk !== 'boolean' ||
        !('mensajeLegal' in responseBody) ||
        !(typeof responseBody.mensajeLegal === 'string' || responseBody.mensajeLegal === null) ||
        !('sugerenciaLegal' in responseBody) ||
        !(
          typeof responseBody.sugerenciaLegal === 'string' ||
          responseBody.sugerenciaLegal === null
        )
      ) {
        throw new Error('El servicio de análisis devolvió un resultado inválido.');
      }

      this.legalDisclosureResult = {
        legalRisk: responseBody.legalRisk,
        mensajeLegal: responseBody.mensajeLegal,
        sugerenciaLegal: responseBody.sugerenciaLegal,
      };
    } catch (error: unknown) {
      console.error('No se pudo analizar el cumplimiento legal:', error);
      this.legalAnalysisError =
        abortController.signal.aborted
          ? 'El análisis tardó demasiado y se canceló. Verifica tu conexión e inténtalo de nuevo.'
          : error instanceof Error
            ? error.message
            : 'Ocurrió un error al analizar la descripción.';
    } finally {
      clearTimeout(timeoutId);
      this.isAnalyzingLegal = false;
      this.changeDetector.detectChanges();
    }
  }

  agregarVideo(): void {
    if (!this.enviandoVideos && this.videosEntrada.length < this.maxVideosPorLote) {
      this.videosEntrada.push({ url: '' });
    }
  }

  quitarVideo(index: number): void {
    if (this.enviandoVideos) return;
    this.videosEntrada.splice(index, 1);
    if (!this.videosEntrada.length) this.videosEntrada.push({ url: '' });
    if (this.casillasInvalidas.size) this.validarCasillasVideo();
    else this.errorVideos = '';
  }

  actualizarVideo(index: number, valor: string): void {
    if (this.enviandoVideos) return;
    const partes = valor.trim().split(/\s+|(?=https?:\/\/)/i).filter(Boolean);
    const cantidad = Math.max(1, partes.length);
    if (this.videosEntrada.length - 1 + cantidad > this.maxVideosPorLote) {
      this.errorVideos = `No se agregaron esos enlaces: puedes usar hasta ${this.maxVideosPorLote} casillas por lote. Pega menos enlaces o envía otro lote.`;
      return;
    }
    if (partes.length <= 1) {
      this.videosEntrada[index].url = partes[0] ?? '';
    } else {
      this.videosEntrada.splice(index, 1, ...partes.map((url) => ({ url })));
    }
    if (this.casillasInvalidas.size) this.validarCasillasVideo();
    else this.errorVideos = '';
  }

  escribirVideo(index: number, input: HTMLInputElement): void {
    this.actualizarVideo(index, input.value);
    input.value = this.videosEntrada[index].url;
  }

  pegarVideos(event: ClipboardEvent, index: number): void {
    const texto = event.clipboardData?.getData('text');
    if (texto === undefined) return;
    event.preventDefault();
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const inicio = input.selectionStart ?? input.value.length;
    const fin = input.selectionEnd ?? inicio;
    this.actualizarVideo(index, input.value.slice(0, inicio) + texto + input.value.slice(fin));
  }

  private validarCasillasVideo(): boolean {
    this.casillasInvalidas.clear();
    this.videosEntrada.forEach((video, index) => {
      if (video.url.trim() && !plataformaVideo(video.url.trim())) this.casillasInvalidas.add(index);
    });
    const numeros = [...this.casillasInvalidas].map((index) => `#${index + 1}`).join(', ');
    this.errorVideos = this.casillasInvalidas.size
      ? `Revisa ${this.casillasInvalidas.size === 1 ? 'la casilla' : 'las casillas'} ${numeros}: el enlace parece incompleto, inválido o no admitido.`
      : '';
    return this.casillasInvalidas.size === 0;
  }

  async iniciarAuditoria(): Promise<void> {
    if (this.enviandoVideos) return;
    this.wakeBackendServer();
    if (!this.usuarioActual) {
      console.error('No se puede iniciar la auditoría sin una sesión autenticada.');
      window.alert('Inicia sesión antes de comenzar una auditoría.');
      return;
    }

    const urls = this.videosEntrada.map((video) => video.url.trim()).filter(Boolean);
    this.errorVideos = '';
    this.mensajeVideos = '';
    this.casillasInvalidas.clear();
    if (!urls.length) {
      window.alert('Ingresa la URL del canal o video que deseas auditar.');
      return;
    }
    if (urls.length > this.maxVideosPorLote) {
      this.errorVideos = `Puedes enviar hasta ${this.maxVideosPorLote} enlaces por lote.`;
      return;
    }
    if (!this.validarCasillasVideo()) return;

    const userId = this.usuarioActual.uid;
    const pendientes = [...urls];
    let enviados = 0;
    this.enviandoVideos = true;
    this.changeDetector.markForCheck();

    try {
      while (pendientes.length) {
        if (this.usuarioActual?.uid !== userId) throw new Error('La sesión cambió durante el envío.');
        const url = pendientes[0];
        const plataforma = plataformaVideo(url);
        if (!plataforma) throw new Error(`El enlace dejó de ser válido: ${url}`);
        const ahora = Timestamp.now();
        await addDoc(collection(this.db, 'monitores'), {
          userId, url, plataforma, status: 'PENDIENTE', tipo: 'linkAuditor',
          ultimaVerificacion: ahora, proximoChequeo: ahora,
        });
        pendientes.shift();
        enviados += 1;
        this.videosEntrada = pendientes.length ? pendientes.map((url) => ({ url })) : [{ url: '' }];
        this.mensajeVideos = `✓ Se enviaron ${enviados} ${enviados === 1 ? 'video' : 'videos'} a revisión. Los resultados aparecerán abajo cuando termine el análisis. Si el servidor estaba en reposo, el primer análisis puede tardar unos 45 segundos o más en arrancar.`;
        this.changeDetector.markForCheck();
      }
    } catch (error: unknown) {
      const details = getErrorDetails(error);
      console.error(`Error al iniciar la auditoría (${details}):`, error);
      this.errorVideos = `No se pudieron enviar todos los videos: ${details}. Los enlaces restantes siguen en las casillas.`;
    } finally {
      this.enviandoVideos = false;
      this.changeDetector.markForCheck();
    }
  }
}
