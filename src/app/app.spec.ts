import { TestBed } from '@angular/core/testing';
import { Auth, GoogleAuthProvider } from '@angular/fire/auth';
import { Firestore, Timestamp } from '@angular/fire/firestore';
import { afterEach } from 'vitest';
import { App } from './app';
import { environment } from '../environments/environment';
import { environment as productionEnvironment } from '../environments/environment.prod';

const {
  addDocMock,
  collectionMock,
  deleteDocMock,
  docMock,
  authInstance,
  authState,
  firestoreInstance,
  getRedirectResultMock,
  limitMock,
  onSnapshotMock,
  onAuthStateChangedMock,
  orderByMock,
  queryMock,
  subscriptionState,
  signInAnonymouslyMock,
  signInWithPopupMock,
  signInWithRedirectMock,
  signOutMock,
  updateDocMock,
  whereMock,
  writeBatchMock,
  batchSetMock,
  batchCommitMock,
  serverTimestampMock,
} = vi.hoisted(() => ({
  addDocMock: vi.fn(),
  collectionMock: vi.fn(),
  deleteDocMock: vi.fn(),
  docMock: vi.fn(),
  authInstance: { name: 'mock-auth', currentUser: { uid: 'user-1' } as { uid: string } | null },
  authState: {
    user: {
      uid: 'user-1',
      displayName: 'Creator User',
      email: 'creator@example.com',
      photoURL: 'https://example.com/avatar.png',
      getIdToken: vi.fn().mockResolvedValue('test-id-token'),
    } as Record<string, unknown> | null,
  },
  firestoreInstance: { name: 'mock-db' },
  getRedirectResultMock: vi.fn(),
  limitMock: vi.fn(),
  onSnapshotMock: vi.fn((reference: { name?: string }, onNext: (snapshot: unknown) => void, _onError?: (error: Error) => void) => {
    if (reference.name === 'mock-document') {
      onNext({
        exists: () => true,
        data: () => ({
          isPremium: subscriptionState.isPremium,
          subscriptionStatus: subscriptionState.status,
        }),
      });
    }
    return vi.fn();
  }),
  onAuthStateChangedMock: vi.fn((_auth: unknown, onUser: (user: unknown) => void) => {
    onUser(authState.user);
    return vi.fn();
  }),
  orderByMock: vi.fn(),
  queryMock: vi.fn(),
  signInAnonymouslyMock: vi.fn(),
  signInWithPopupMock: vi.fn(),
  signInWithRedirectMock: vi.fn(),
  signOutMock: vi.fn(),
  updateDocMock: vi.fn(),
  subscriptionState: { status: 'inactive', isPremium: false },
  whereMock: vi.fn(),
  writeBatchMock: vi.fn(),
  batchSetMock: vi.fn(),
  batchCommitMock: vi.fn(),
  serverTimestampMock: vi.fn(),
}));

vi.mock('@angular/fire/auth', async (importOriginal) => {
  const auth = await importOriginal<typeof import('@angular/fire/auth')>();
  return {
    ...auth,
    getRedirectResult: getRedirectResultMock,
    onAuthStateChanged: onAuthStateChangedMock,
    signInAnonymously: signInAnonymouslyMock,
    signInWithPopup: signInWithPopupMock,
    signInWithRedirect: signInWithRedirectMock,
    signOut: signOutMock,
  };
});

vi.mock('@angular/fire/firestore', async (importOriginal) => {
  const firestore = await importOriginal<typeof import('@angular/fire/firestore')>();
  return {
    ...firestore,
    addDoc: addDocMock,
    collection: collectionMock,
    deleteDoc: deleteDocMock,
    doc: docMock,
    limit: limitMock,
    onSnapshot: onSnapshotMock,
    orderBy: orderByMock,
    query: queryMock,
    serverTimestamp: serverTimestampMock,
    updateDoc: updateDocMock,
    where: whereMock,
    writeBatch: writeBatchMock,
  };
});

function getSnapshotListener<T>(collectionName: string): ((snapshot: T) => void) | undefined {
  const queryReference = queryMock.mock.results.find(
    ({ value }) => value?.collectionName === collectionName,
  )?.value;
  return onSnapshotMock.mock.calls.find(([reference]) => reference === queryReference)?.[1] as
    | ((snapshot: T) => void)
    | undefined;
}

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('Unexpected network request in unit test')),
    );
    authInstance.currentUser = { uid: 'user-1' };
    authState.user = {
      uid: 'user-1',
      displayName: 'Creator User',
      email: 'creator@example.com',
      photoURL: 'https://example.com/avatar.png',
      getIdToken: vi.fn().mockResolvedValue('test-id-token'),
    };
    subscriptionState.status = 'inactive';
    subscriptionState.isPremium = false;
    collectionMock.mockImplementation(
      (_db: unknown, collectionName: string) => ({ name: 'mock-collection', collectionName }),
    );
    docMock.mockImplementation((reference: { name?: string; collectionName?: string }, id?: string) =>
      reference.name === 'mock-collection'
        ? { name: reference.collectionName, id: id ?? 'new-contract' }
        : { name: 'mock-document' },
    );
    writeBatchMock.mockReturnValue({ set: batchSetMock, commit: batchCommitMock });
    batchCommitMock.mockResolvedValue(undefined);
    serverTimestampMock.mockReturnValue({ serverTimestamp: true });
    limitMock.mockReturnValue({ limit: 1 });
    orderByMock.mockReturnValue({ orderBy: ['timestamp', 'desc'] });
    whereMock.mockReturnValue({ where: ['userId', '==', 'user-1'] });
    queryMock.mockImplementation(
      (reference: { collectionName?: string }) => ({
        name: 'mock-query',
        collectionName: reference.collectionName,
      }),
    );
    addDocMock.mockResolvedValue({ id: 'request-1' });
    deleteDocMock.mockResolvedValue(undefined);
    updateDocMock.mockResolvedValue(undefined);
    signInWithPopupMock.mockResolvedValue(undefined);
    signInWithRedirectMock.mockResolvedValue(undefined);
    getRedirectResultMock.mockResolvedValue(null);
    signInAnonymouslyMock.mockResolvedValue({ user: { uid: 'demo-user-1' } });
    signOutMock.mockResolvedValue(undefined);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        { provide: Auth, useValue: authInstance },
        { provide: Firestore, useValue: firestoreInstance },
      ],
    }).compileComponents();
  });

  it('sends a mass review to the selected endpoint and displays the returned report', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.massAuditKind = 'batch';
    app.massBatchUrls = [
      'https://youtu.be/abcdefghijk',
      'https://youtu.be/01234567890',
      '',
      '',
      '',
    ];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        report: {
          analyzed: 2, healthy: 0, broken: 1, withoutDisclosure: 1,
          items: [
            { url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Reseña de cafetera', error: null, legalRisk: true,
              links: [{ url: 'https://shop.example/item', status: 'roto' }] },
            { url: 'https://youtu.be/01234567890', title: 'Unboxing', error: null, legalRisk: false,
              links: [{ url: 'https://ok.example/a', status: 'ok' }, { url: 'https://slow.example/b', status: 'desconocido' }] },
          ],
        },
      }),
    });

    vi.stubGlobal('fetch', fetchMock);
    await app.runMassAudit();
    fixture.detectChanges();
    expect(fetchMock).toHaveBeenCalledWith('/api/audit/batch', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        urls: ['https://youtu.be/abcdefghijk', 'https://youtu.be/01234567890'], automatic: false,
      }),
    }));
    const root: HTMLElement = fixture.nativeElement;
    const metrics = [...root.querySelectorAll('.audit-metric')].map((m) => m.textContent ?? '');
    expect(metrics).toHaveLength(4);
    expect(metrics[2]).toContain('Estás perdiendo ventas aquí');
    expect(metrics[3]).toContain('Riesgo de multa o desmonetización');
    const cards = root.querySelectorAll('.video-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('Reseña de cafetera');
    expect(cards[0].textContent).toContain('Requiere atención');
    expect(cards[0].textContent).toContain('Falta aviso de publicidad en la descripción');
    expect(cards[0].textContent).toContain('✖ Roto o agotado — Cambiar link');
    expect(cards[0].querySelector('.video-studio-button')?.getAttribute('href'))
      .toBe('https://studio.youtube.com/video/abcdefghijk/edit');
    expect(cards[1].textContent).toContain('Todo en orden');
    expect(cards[1].textContent).toContain('✔ Funciona bien');
    expect(cards[1].textContent).toContain('ℹ Sitio protegido / revisar manual');
    expect(cards[1].textContent).not.toContain('No se pudo comprobar');

    const filters = root.querySelectorAll<HTMLButtonElement>('.audit-filter');
    filters[1].click();
    fixture.detectChanges();
    expect(root.querySelectorAll('.video-card')).toHaveLength(1);
    filters[2].click();
    fixture.detectChanges();
    expect(root.querySelectorAll('.video-card')).toHaveLength(1);
    expect(root.querySelector('.video-card')?.textContent).toContain('Unboxing');
    fixture.destroy();
  });

  it('highlights the selected audit option and explains what to paste', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const tabs = root.querySelectorAll<HTMLButtonElement>('.mass-audit-tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0].getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('#mass-audit-help')?.textContent).toContain('canal de YouTube');
    tabs[1].click();
    fixture.detectChanges();
    expect(tabs[1].getAttribute('aria-pressed')).toBe('true');
    expect(tabs[0].getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('#mass-audit-help')?.textContent).toContain('página de enlaces o perfil');
    tabs[2].click();
    fixture.detectChanges();
    expect(tabs[2].getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('#mass-audit-help')?.textContent).toContain('casilla por video');
    expect(root.querySelectorAll('.mass-audit-url-fields input[type="url"]').length).toBe(5);
    fixture.destroy();
  });

  it('opens the import panel with three labeled editable rows and file options', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const toggle = root.querySelector<HTMLButtonElement>('.contract-import-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = root.querySelector<HTMLElement>('#contract-import-panel')!;
    expect(panel.querySelectorAll('.contract-import-row')).toHaveLength(3);
    for (const label of ['Marca', 'Monto ($)', 'Inicio', 'Vencimiento', 'Link del video']) {
      expect(panel.textContent).toContain(label);
    }
    expect(panel.querySelectorAll('input[type="date"]')).toHaveLength(6);
    expect(panel.querySelectorAll('input[type="url"]')).toHaveLength(3);
    expect(panel.querySelector('input[type="file"]')?.getAttribute('accept')).toContain('.csv');
    expect(panel.querySelector('.contract-import-template')?.textContent).toContain('Descargar plantilla');
    expect(panel.querySelector('.contract-import-add')?.textContent).toContain('Agregar otra fila');
    expect(panel.querySelector('.contract-import-paste')?.textContent).toContain('Pegar desde Excel');
    expect(panel.querySelector<HTMLButtonElement>('.contract-import-submit')?.disabled).toBe(true);
    fixture.destroy();
  });

  it('adds and removes editable contract import rows', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    expect(app.contratosImportRows).toHaveLength(3);
    app.agregarFilaImportacion();
    expect(app.contratosImportRows).toHaveLength(4);
    app.quitarFilaImportacion(1);
    expect(app.contratosImportRows).toHaveLength(3);
    fixture.destroy();
  });

  it('fills editable rows from copied spreadsheet columns', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: vi.fn().mockResolvedValue('Nike\t5000\t2026-01-01\t2026-02-01\thttps://youtu.be/abcdefghijk') },
    });
    try {
      await fixture.componentInstance.pegarDesdeExcel();
      expect(fixture.componentInstance.contratosImportRows[0]).toEqual({
        brandName: 'Nike',
        amount: '5000',
        startDate: '2026-01-01',
        endDate: '2026-02-01',
        videoUrl: 'https://youtu.be/abcdefghijk',
      });
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
      else Reflect.deleteProperty(navigator, 'clipboard');
      fixture.destroy();
    }
  });

  it('shows review errors and does not treat an incomplete response as a success', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.massAuditInput = 'https://example.com/';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ report: { analyzed: 0 } }),
    }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.runMassAudit();
    expect(app.massAuditReport).toBeNull();
    expect(app.massAuditError).toContain('resultado incompleto');
    error.mockRestore();
    fixture.destroy();
  });

  it('replaces browser screenshot timeout details with a clear audit message', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.massAuditInput = 'https://youtu.be/abcdefghijk';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => ({ error: 'page.screenshot: Timeout 10000ms exceeded while taking screenshot' }),
    }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.runMassAudit();
    expect(app.massAuditError).toBe(
      'La plataforma tardó demasiado en responder; intenta revisar este video de nuevo en unos segundos.',
    );
    error.mockRestore();
    fixture.destroy();
  });

  it.each([
    ['channel', '/api/audit/channel', 'https://www.youtube.com/@creator'],
    ['link-in-bio', '/api/audit/link-in-bio', 'https://example.com/bio'],
  ] as const)('sends the %s request to its corresponding endpoint', async (kind, path, url) => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    fixture.componentInstance.massAuditKind = kind;
    fixture.componentInstance.massAuditInput = url;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ report: { analyzed: 0, healthy: 0, broken: 0, withoutDisclosure: 0, items: [] } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await fixture.componentInstance.runMassAudit();
    expect(fetchMock).toHaveBeenCalledWith(path, expect.objectContaining({
      body: JSON.stringify({ url, automatic: false }),
    }));
    fixture.destroy();
  });

  it('shows unread scheduled alerts and marks them in the user subcollection', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(collectionMock).toHaveBeenCalledWith(firestoreInstance, 'users', 'user-1', 'alerts');
    const reference = collectionMock.mock.results.find(
      (_, index) => collectionMock.mock.calls[index]?.[1] === 'users',
    )?.value;
    const listener = onSnapshotMock.mock.calls.find(([ref]) => ref === reference)?.[1];
    expect(listener).toBeDefined();
    listener?.({ docs: [{
      id: 'notice-1',
      data: () => ({ mensaje: 'Tu contrato vence hoy.', leida: false, createdAt: Timestamp.now() }),
    }] });
    fixture.componentInstance.centroAlertasAbierto = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('1 sin leer');
    expect(fixture.nativeElement.textContent).toContain('Tu contrato vence hoy.');
    await fixture.componentInstance.leerAlertaProgramada('notice-1');
    expect(docMock).toHaveBeenCalledWith(firestoreInstance, 'users', 'user-1', 'alerts', 'notice-1');
    expect(updateDocMock).toHaveBeenCalledWith(expect.anything(), { leida: true });
    fixture.destroy();
  });

  it('shows the contract count and plan-specific limit', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Contratos activos: 0 de 3 disponibles en tu plan');
    const listener = onSnapshotMock.mock.calls.find(([reference]) => reference.name === 'mock-document')?.[1];
    listener?.({ exists: () => true, data: () => ({ subscriptionStatus: 'active', plan: 'creator' }) });
    expect(fixture.nativeElement.textContent).toContain('Contratos activos: 0 de 25 disponibles en tu plan');
    listener?.({ exists: () => true, data: () => ({ subscriptionStatus: 'active', plan: 'pro' }) });
    expect(fixture.nativeElement.textContent).toContain('Contratos activos: 0 de 80 disponibles en tu plan');
    fixture.destroy();
  });

  it('sends all filled table rows through the quota-protected API', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.subscribedPlan = 'creator';
    app.isSubscribed = true;
    app.contratosImportRows = [
      { brandName: 'Marca, Uno', amount: '100', startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijk' },
      { brandName: 'Marca Dos', amount: '200', startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijl' },
      { brandName: 'Marca Tres', amount: '300', startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijm' },
    ];
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await app.importarContratos();
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({
      body: JSON.stringify({ contracts: [
        { brandName: 'Marca, Uno', amount: 100, startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijk' },
        { brandName: 'Marca Dos', amount: 200, startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijl' },
        { brandName: 'Marca Tres', amount: 300, startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijm' },
      ], bulk: true }),
    }));
    expect(app.mensajeContratos).toContain('3 contratos');
    fixture.destroy();
  });

  it('rejects free imports, malformed rows and local quota overflows without sending', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    app.contratosImportRows[0] = {
      brandName: 'Marca', amount: '1', startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijk',
    };
    await app.importarContratos();
    expect(app.brandDealError).toContain('planes Creador y Pro');
    app.subscribedPlan = 'creator';
    app.contratosImportRows[0].amount = 'sin monto';
    await app.importarContratos();
    expect(app.brandDealError).toContain('cinco casillas');
    app.contratosImportRows = Array.from({ length: 26 }, () => ({
      brandName: 'Marca', amount: '1', startDate: '2026-01-01', endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijk',
    }));
    await app.importarContratos();
    expect(app.brandDealError).toContain('25 contratos');
    expect(fetchMock).not.toHaveBeenCalled();
    error.mockRestore();
    fixture.destroy();
  });

  it('loads a CSV or TXT file and rejects oversized and unsupported files', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const file = { name: 'contratos.csv', size: 20, text: vi.fn().mockResolvedValue('Marca | 1') };
    const input = { files: [file], value: 'contratos.csv' };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.leerArchivoContratos({ target: input } as unknown as Event);
    expect(app.brandDealError).toContain('Marca, Monto, Inicio');
    expect(input.value).toBe('');
    file.text.mockResolvedValue([
      'Marca,Monto,Inicio,Vencimiento,URL',
      'Nike,5000,2026-01-01,2026-02-01,https://youtu.be/abcdefghijk',
    ].join('\n'));
    await app.leerArchivoContratos({ target: input } as unknown as Event);
    expect(app.contratosImportRows[0]).toEqual({
      brandName: 'Nike', amount: '5000', startDate: '2026-01-01',
      endDate: '2026-02-01', videoUrl: 'https://youtu.be/abcdefghijk',
    });
    file.name = 'contratos.pdf';
    await app.leerArchivoContratos({ target: input } as unknown as Event);
    expect(app.brandDealError).toContain('CSV o TXT');
    file.name = 'contratos.txt';
    file.size = 65_537;
    await app.leerArchivoContratos({ target: input } as unknown as Event);
    expect(app.brandDealError).toContain('64 KB');
    error.mockRestore();
    fixture.destroy();
  });

  it('requests a contract proof using the signed-in user and displays server errors', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.isSubscribed = true;
    app.brandDeals = [{
      id: 'contract-1', brandName: 'Marca', campaignName: 'Marca', amount: 5,
      startDate: Timestamp.now(), endDate: Timestamp.now(), linkOrNote: '',
      status: 'active', videoUrl: 'https://youtu.be/abcdefghijk',
    }];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false, status: 403, headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => ({ error: 'Tu plan no incluye comprobantes PDF.' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.descargarComprobante(app.brandDeals[0]);
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts/contract-1/proof',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-id-token' }) }));
    expect(app.brandDealError).toContain('Tu plan no incluye comprobantes PDF.');
    expect(app.contratosDescargando.size).toBe(0);
    error.mockRestore();
    fixture.destroy();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    expect(app).toBeTruthy();
    expect(collectionMock).not.toHaveBeenCalledWith({ name: 'mock-db' }, 'solicitudes_precios');
    expect(collectionMock).toHaveBeenCalledWith({ name: 'mock-db' }, 'monitores');
    expect(onSnapshotMock).toHaveBeenCalledWith(
      queryMock.mock.results[0]?.value,
      expect.any(Function),
    );
    expect(collectionMock).toHaveBeenCalledWith({ name: 'mock-db' }, 'scans_history');
    expect(whereMock).toHaveBeenCalledWith('userId', '==', 'user-1');
    fixture.destroy();
    for (const result of onSnapshotMock.mock.results) {
      expect(result.value).toHaveBeenCalledOnce();
    }
  });

  it('uses the Firebase authentication domain in both environments', () => {
    expect(environment.firebaseConfig.authDomain).toBe('creatorguard-2f508.firebaseapp.com');
    expect(productionEnvironment.firebaseConfig.authDomain).toBe('creatorguard-2f508.firebaseapp.com');
  });

  it('unifies video analysis and keeps the price form unavailable in both plan views', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    for (const premium of [false, true]) {
      fixture.componentInstance.isSubscribed = premium;
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      expect(element.textContent).toContain('1. Revisa tus Videos');
      expect(element.textContent).toContain('2. Control de Patrocinios');
      expect(element.textContent).toContain('Próximamente: Vigilante Automático de Precios');
      expect(element.textContent).not.toContain('Probar solo texto de descripción');
      expect(element.querySelector('[name="productUrl"]')).toBeNull();
      expect(element.querySelector('.summary-header .report-button')).not.toBeNull();
      expect(element.querySelector('.summary-header [data-dashboard-tool="1"]')).not.toBeNull();
      expect(element.querySelector('.audit-source-inputs')).toBeNull();
      expect(element.querySelector('#auditVideoUrl-0')).toBeNull();
      expect(element.textContent).not.toContain('+ Agregar otro enlace');
      expect(element.textContent).not.toContain('Analizar mis videos');
      expect(element.querySelectorAll('.mass-audit-tab')).toHaveLength(3);
      expect(element.querySelector('.audit-results-grid')).not.toBeNull();
      expect(element.textContent).not.toContain('máx. 10');
    }
    fixture.destroy();
  });

  it('shows Vidoo, actionable color guides and the simplified sponsorship form', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.brand-name')?.textContent).toContain('Vidoo');
    expect(root.querySelector('.brand-caption')?.textContent).toContain('Tus videos ganando dinero y sin multas');
    expect(root.querySelector('.sales-hero h2')?.textContent).toContain('Deja de perder dinero en tus videos');
    expect(root.querySelectorAll('.hero-card')).toHaveLength(2);
    const videoGuide = root.querySelector('[aria-label="Guía de colores de resultados de video"]');
    expect(videoGuide?.textContent).toContain('¿Qué significan los colores del resultado?');
    expect(videoGuide?.textContent).toContain('Cambia el enlace');
    expect(videoGuide?.textContent).toContain('Copiar #publicidad');
    const contractGuide = root.querySelector('[aria-label="Guía de colores de patrocinios"]');
    expect(contractGuide?.textContent).toContain('Contrato vigente');
    expect(contractGuide?.textContent).toContain('Contrato vencido');
    expect(contractGuide?.textContent).toContain('Seguimiento finalizado');
    expect(contractGuide?.textContent).toContain('Ya quité el link de mi video');
    const form = root.querySelector('.contract-form')!;
    expect(form.querySelectorAll('input')).toHaveLength(5);
    for (const name of ['brandName', 'brandDealAmount', 'brandDealStartDate', 'brandDealEndDate', 'brandDealVideoUrl']) {
      expect(form.querySelector(`input[name="${name}"]`)).not.toBeNull();
    }
    expect(form.querySelector('[name="brandDealLinkOrNote"]')).toBeNull();
    fixture.destroy();
  });

  it('does not present missing audit results or zero links as a successful check', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('monitores');
    if (!listener) throw new Error('Audit listener missing');
    listener({ docs: [
      { id: 'zero', data: () => ({ userId: 'user-1', tipo: 'linkAuditor', url: 'https://youtu.be/abcdefghijk', status: 'PROCESADO', enlacesTotales: 0 }) },
      { id: 'missing', data: () => ({ userId: 'user-1', tipo: 'linkAuditor', url: 'https://youtu.be/abcdefghijl', status: 'PROCESADO', enlacesTotales: 2 }) },
    ] });
    fixture.detectChanges();
    const cards: NodeListOf<HTMLElement> = fixture.nativeElement.querySelectorAll('.audit-error-card');
    expect(cards[0].textContent).toContain('No encontramos enlaces');
    expect(cards[1].textContent).toContain('resultado completo de los enlaces no está disponible');
    for (const card of cards) {
      expect(card.textContent).not.toContain('Todos tus enlaces funcionan bien');
      expect(card.textContent).toContain('La revisión legal aún no está disponible');
    }
    fixture.destroy();
  });

  it('should create, list, complete, and delete contracts for the signed-in user', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;

    expect(collectionMock).toHaveBeenCalledWith({ name: 'mock-db' }, 'contracts');
    expect(whereMock).toHaveBeenCalledWith('userId', '==', 'user-1');

    app.brandName = 'Acme';
    app.brandDealAmount = 1250;
    app.brandDealStartDate = '2026-01-01';
    app.brandDealEndDate = '2099-12-01';
    app.brandDealVideoUrl = 'https://youtube.com/watch?v=abcdefghijk';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await app.crearContrato();

    expect(fetchMock).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({
      body: JSON.stringify({ contracts: [{
        brandName: 'Acme', amount: 1250, startDate: '2026-01-01', endDate: '2099-12-01',
        videoUrl: 'https://youtube.com/watch?v=abcdefghijk',
      }], bulk: false }),
    }));

    const contractsListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('contracts');
    if (!contractsListener) {
      throw new Error('Contracts Firestore listener was not registered');
    }
    contractsListener({
      docs: [
        {
          id: 'contract-1',
          data: () => ({
            userId: 'user-1',
            brandName: 'Acme',
            campaignName: 'Acme',
            amount: 1250,
            startDate: Timestamp.fromDate(new Date('2026-01-01T00:00:00')),
            endDate: Timestamp.fromDate(new Date('2026-12-01T23:59:59.999')),
            linkOrNote: 'https://example.com/campaign',
            status: 'active',
          }),
        },
        {
          id: 'contract-expired-active',
          data: () => ({
            userId: 'user-1',
            brandName: 'Acme',
            campaignName: 'Acme',
            amount: 1250,
            startDate: Timestamp.fromDate(new Date('2025-01-01T00:00:00')),
            endDate: Timestamp.fromDate(new Date('2025-12-01T23:59:59.999')),
            linkOrNote: 'https://acme.example/campaign',
            status: 'expired',
            enlaceSigueActivo: true,
            videoUrl: 'https://youtube.com/watch?v=video-1',
          }),
        },
      ],
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.contracts-panel')?.textContent).toContain('Acme');
    expect(fixture.nativeElement.querySelector('.contracts-panel')?.textContent).toContain(
      '1,250.00',
    );
    expect(fixture.nativeElement.querySelector('.contracts-panel')?.textContent).toContain(
      'Contrato vencido — Enlace activo detectado (regalando publicidad)',
    );
    expect(fixture.nativeElement.querySelector('.contracts-panel')?.textContent).toContain(
      'Abrir video patrocinado',
    );

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await app.marcarContratoCumplido('contract-1');
    expect(updateDocMock).toHaveBeenCalledWith(
      { name: 'mock-document' },
      expect.objectContaining({ status: 'completed', completedAt: expect.any(Timestamp) }),
    );
    await app.eliminarContrato('contract-1');
    expect(deleteDocMock).toHaveBeenCalledWith({ name: 'mock-document' });
    fixture.destroy();
  });

  it.each(['', 'not-a-url', 'javascript:alert(1)', 'https://user@example.com', 'https://youtube.com/?feature=share', 'https://youtube.com/watch?v=short', 'https://youtube.com/@channel', 'https://youtu.be/short'])(
    'requires a valid sponsored video URL: %s',
    async (videoUrl) => {
      const fixture = TestBed.createComponent(App);
      fixture.detectChanges();
      const app = fixture.componentInstance;
      app.brandName = 'Acme';
      app.brandDealAmount = 100;
      app.brandDealStartDate = '2026-01-01';
      app.brandDealEndDate = '2026-12-01';
      app.brandDealVideoUrl = videoUrl;
      await app.crearContrato();
      expect(addDocMock).not.toHaveBeenCalled();
      expect(app.brandDealError).toContain('enlace completo de un video válido');
      fixture.destroy();
    },
  );

  it('should listen to and render only the current user alerts', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(collectionMock).toHaveBeenCalledWith({ name: 'mock-db' }, 'alertas');
    expect(whereMock).toHaveBeenCalledWith('userId', '==', 'user-1');

    const alertsListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('alertas');
    if (!alertsListener) {
      throw new Error('Alerts Firestore listener was not registered');
    }

    alertsListener({
      docs: [
        {
          id: 'alert-1',
          data: () => ({
            userId: 'user-1',
            tipo: 'price_watchdog',
            mensaje: 'El precio cambió.',
            url: 'https://example.com/product',
            leida: false,
            createdAt: Timestamp.fromDate(new Date('2026-01-01T12:00:00Z')),
          }),
        },
        {
          id: 'alert-contract-critical',
          data: () => ({
            userId: 'user-1',
            tipo: 'contract_expiration_critical',
            mensaje: 'Contrato vencido: enlace publicado.',
            url: 'https://youtube.com/watch?v=video-1',
            leida: false,
            createdAt: Timestamp.fromDate(new Date('2026-01-02T12:00:00Z')),
          }),
        },
      ],
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.alerts-panel')?.textContent).toContain(
      'El precio cambió.',
    );
    expect(fixture.nativeElement.querySelector('.alerts-panel')?.textContent).toContain(
      'https://example.com/product',
    );
    expect(fixture.nativeElement.querySelector('.alerts-panel')?.textContent).toContain(
      'Contrato vencido — Enlace activo detectado (regalando publicidad)',
    );
    await fixture.componentInstance.marcarAlertaLeida('alert-1');
    expect(updateDocMock).toHaveBeenCalledWith({ name: 'mock-document' }, { leida: true });
    fixture.destroy();
  });

  it('renders human alert labels and colors without exposing type codes', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('alertas');
    if (!listener) throw new Error('Alerts listener missing');
    const types = ['price_watchdog', 'contract_expiration', 'link_auditor', 'compliance_risk'];
    listener({ docs: types.map((type, index) => ({
      id: type, data: () => ({
        userId: 'user-1', tipo: type, mensaje: 'Tienes una novedad.', url: '',
        leida: true, createdAt: Timestamp.fromMillis(100 - index),
      }),
    })) });
    fixture.detectChanges();
    const cards: NodeListOf<HTMLElement> = fixture.nativeElement.querySelectorAll('.creator-alert');
    expect(cards).toHaveLength(4);
    for (const [index, css, label] of [
      [0, 'alert-price', 'Vigilante de Precios'],
      [1, 'alert-contract', '#2 Control de Patrocinios'],
      [2, 'alert-link', '#1 Análisis de video · Enlaces'],
      [3, 'alert-legal', '#1 Análisis de video · Aviso legal'],
    ] as const) {
      expect(cards[index].classList.contains(css)).toBe(true);
      expect(cards[index].textContent).toContain(label);
      expect(cards[index].textContent).not.toContain(types[index]);
    }
    fixture.destroy();
  });

  it('shows specific link issues and individual legal results for audited videos', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const monitorListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('monitores');
    const scanListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('scans_history');
    if (!monitorListener || !scanListener) throw new Error('Audit listeners missing');
    monitorListener({ docs: [
      { id: 'm1', data: () => ({
        userId: 'user-1', tipo: 'linkAuditor', status: 'PROCESADO',
        url: 'https://youtube.com/watch?v=abcdefghijk', reportId: 'r1',
        enlacesTotales: 2, enlacesRotos: 1, enlacesAgotados: 0, resultadoLegal: 'RIESGO',
      }) },
      { id: 'm2', data: () => ({
        userId: 'user-1', tipo: 'linkAuditor', status: 'PROCESADO',
        url: 'https://youtube.com/watch?v=abcdefghijl',
        enlacesTotales: 1, enlacesRotos: 0, enlacesAgotados: 0, resultadoLegal: 'SEGURO',
      }) },
      { id: 'm3', data: () => ({
        userId: 'user-1', tipo: 'linkAuditor', status: 'PENDIENTE',
        url: 'https://youtube.com/watch?v=abcdefghijm',
      }) },
      { id: 'm4', data: () => ({
        userId: 'user-1', tipo: 'linkAuditor', status: 'PROCESADO',
        url: 'https://youtube.com/watch?v=abcdefghijn', enlacesTotales: 0,
      }) },
    ] });
    scanListener({ docs: [{ id: 'r1', data: () => ({
      userId: 'user-1', links: [{ url: 'https://shop.example/roto', status: 'roto' }],
    }) }] });
    fixture.detectChanges();
    const html = fixture.nativeElement.textContent as string;
    expect(html).toContain('Enlaces encontrados en la descripción: 2');
    expect(html).toContain('Enlace roto: https://shop.example/roto');
    expect(html).toContain('✓ Todos tus enlaces funcionan bien');
    expect(html).not.toContain('PROCESADO');
    expect(html).toContain('Posible riesgo de multa');
    expect(html).toContain('Sin riesgo legal detectado');
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    vi.stubGlobal('navigator', { clipboard });
    const cards: NodeListOf<HTMLElement> = fixture.nativeElement.querySelectorAll('.audit-error-card');
    expect(cards).toHaveLength(4);
    expect(cards[0].querySelectorAll('.audit-result-column')).toHaveLength(2);
    expect(cards[1].querySelectorAll('.audit-result-column')).toHaveLength(2);
    expect(cards[0].querySelectorAll('.result-column-risk')).toHaveLength(2);
    expect(cards[1].querySelectorAll('.result-column-safe')).toHaveLength(2);
    expect(cards[2].querySelectorAll('.result-column-safe, .result-column-risk')).toHaveLength(0);
    expect(cards[3].querySelectorAll('.result-column-safe, .result-column-risk')).toHaveLength(0);
    const button: HTMLButtonElement = cards[0].querySelector('.copy-disclosure-button')!;
    button.click();
    await fixture.whenStable();
    expect(clipboard.writeText).toHaveBeenCalledWith('#publicidad');
    fixture.destroy();
  });

  it('renders all alerts and deletes only an alert owned by the current user', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('alertas');
    if (!listener) throw new Error('Alerts listener missing');
    listener({ docs: Array.from({ length: 6 }, (_, index) => ({
      id: `alert-${index}`,
      data: () => ({
        userId: 'user-1', tipo: 'test', mensaje: `Alerta ${index}`, url: '',
        leida: true, createdAt: Timestamp.fromMillis(index + 1),
      }),
    })) });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.alerts-heading').textContent).toContain('Tus alertas (6)');
    expect(fixture.nativeElement.querySelector('.contracts-panel .alerts-panel')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.alert-actions')?.textContent).toContain('Entendido (borrar aviso)');
    expect(fixture.nativeElement.querySelector('.alert-actions')?.querySelectorAll('button')).toHaveLength(1);
    expect(fixture.nativeElement.querySelectorAll('.creator-alert')).toHaveLength(6);
    expect(fixture.nativeElement.querySelector('.alerts-list').classList.contains('alerts-scroll')).toBe(true);
    await fixture.componentInstance.eliminarAlerta('alert-1');
    expect(docMock).toHaveBeenCalledWith(firestoreInstance, 'alertas', 'alert-1');
    expect(deleteDocMock).toHaveBeenCalledOnce();
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    await fixture.componentInstance.eliminarAlerta('other-user-alert');
    expect(deleteDocMock).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalled();
    fixture.destroy();
  });

  it('keeps alerts visible while loading, when empty, and after a listener error', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.alerts-panel')?.textContent).toContain('Cargando tus alertas');
    const listener = getSnapshotListener<{ docs: never[] }>('alertas');
    if (!listener) throw new Error('Alerts listener missing');
    listener({ docs: [] });
    fixture.detectChanges();
    expect(root.querySelector('.alerts-empty')?.textContent).toContain('Sin alertas pendientes');
    expect(root.querySelector('.alerts-clear')).toBeNull();
    const alertQuery = queryMock.mock.results.find(({ value }) => value?.collectionName === 'alertas')?.value;
    const call = onSnapshotMock.mock.calls.find(([reference]) => reference === alertQuery);
    const onError = call?.[2] as ((error: Error) => void) | undefined;
    if (!onError) throw new Error('Alerts error listener missing');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    onError(new Error('permission denied'));
    fixture.detectChanges();
    expect(root.querySelector('.alerts-load-error')?.textContent).toContain('No se pudieron cargar');
    expect(root.querySelector('.alerts-empty')).toBeNull();
    errorSpy.mockRestore();
    fixture.destroy();
  });

  it('sends an expired contract to the server and reports write failures', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.brandName = 'Samsung';
    app.brandDealAmount = 100;
    app.brandDealStartDate = '2000-01-01';
    app.brandDealEndDate = '2000-01-02';
    app.brandDealVideoUrl = 'https://youtu.be/abcdefghijk';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await app.crearContrato();
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({
      body: expect.stringContaining('"endDate":"2000-01-02"'),
    }));
    expect(addDocMock).not.toHaveBeenCalled();
    app.brandName = 'Samsung';
    app.brandDealAmount = 100;
    app.brandDealEndDate = '2000-01-02';
    app.brandDealVideoUrl = 'https://youtu.be/abcdefghijk';
    fetchMock.mockImplementation((url: string) => url === '/api/contracts'
      ? Promise.reject(new Error('permission-denied')) : Promise.resolve({ ok: true }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.crearContrato();
    expect(app.brandDealError).toContain('permission-denied');
    expect(app.brandName).toBe('Samsung');
    errorSpy.mockRestore();
    fixture.destroy();
  });

  it('keeps a contract ending today active until the end of the local day', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const today = new Date();
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    app.brandName = 'Marca';
    app.brandDealAmount = 1;
    app.brandDealStartDate = date;
    app.brandDealEndDate = date;
    app.brandDealVideoUrl = 'https://youtu.be/abcdefghijk';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await app.crearContrato();
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts', expect.anything());
    expect(batchCommitMock).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('confirms clearing alerts and reports partial deletion failures', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('alertas');
    if (!listener) throw new Error('Alerts listener missing');
    listener({ docs: ['a', 'b'].map((id) => ({
      id, data: () => ({
        userId: 'user-1', tipo: 'test', mensaje: id, url: '', leida: false,
        createdAt: Timestamp.now(),
      }),
    })) });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    await fixture.componentInstance.limpiarAlertas();
    expect(deleteDocMock).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    deleteDocMock.mockRejectedValueOnce(new Error('permission denied')).mockResolvedValueOnce(undefined);
    await fixture.componentInstance.limpiarAlertas();
    expect(deleteDocMock).toHaveBeenCalledTimes(2);
    expect(docMock).toHaveBeenCalledWith(firestoreInstance, 'alertas', 'a');
    expect(docMock).toHaveBeenCalledWith(firestoreInstance, 'alertas', 'b');
    expect(alert).toHaveBeenCalledWith(expect.stringContaining('1 alertas'));
    fixture.destroy();
  });

  it('shows a specific message for an end date earlier than the start date', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.brandName = 'Acme';
    app.brandDealAmount = 100;
    app.brandDealStartDate = '2027-01-02';
    app.brandDealEndDate = '2027-01-01';
    app.brandDealVideoUrl = 'https://youtube.com/watch?v=abcdefghijk';
    await app.crearContrato();
    expect(app.brandDealError).toBe('La fecha de vencimiento debe ser igual o posterior a la fecha de inicio.');
    expect(addDocMock).not.toHaveBeenCalled();
    app.brandDealEndDate = '2027-01-02';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await app.crearContrato();
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts', expect.anything());
    fixture.destroy();
  });

  it('renders contract status badges, video links, and delete controls', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('contracts');
    if (!listener) throw new Error('Contracts listener missing');
    listener({ docs: [
      { id: 'active', data: () => ({
        userId: 'user-1', brandName: 'Activa', campaignName: 'Campaña', amount: 100,
        startDate: Timestamp.fromDate(new Date('2025-01-01')),
        endDate: Timestamp.fromDate(new Date('2099-01-01')),
        linkOrNote: '', status: 'active', videoUrl: 'https://youtu.be/abcdefghijk',
      }) },
      { id: 'expired', data: () => ({
        userId: 'user-1', brandName: 'Vencida', campaignName: 'Campaña', amount: 100,
        startDate: Timestamp.fromDate(new Date('2020-01-01')),
        endDate: Timestamp.fromDate(new Date('2021-01-01')),
        linkOrNote: '', status: 'expired', videoUrl: 'https://youtu.be/abcdefghijk',
      }) },
      { id: 'completed', data: () => ({
        userId: 'user-1', brandName: 'Retirada', campaignName: 'Campaña', amount: 100,
        startDate: Timestamp.fromDate(new Date('2020-01-01')),
        endDate: Timestamp.fromDate(new Date('2022-01-01')),
        linkOrNote: '', status: 'completed', videoUrl: 'https://youtu.be/abcdefghijk',
      }) },
    ] });
    fixture.detectChanges();
    const cards: NodeListOf<HTMLElement> = fixture.nativeElement.querySelectorAll('.contract-card');
    expect(cards).toHaveLength(3);
    const explanation = fixture.nativeElement.querySelector('.contract-follow-up') as HTMLElement;
    expect(explanation.textContent).toContain('¿Cómo funciona el seguimiento de tus contratos?');
    expect(Array.from(explanation.querySelectorAll('li'), (item) => item.textContent?.trim())).toEqual([
      '1. Mientras tu acuerdo este vigente (Verde): Tu contrato sigue dentro de las fechas acordadas con la marca. Tu enlace debe permanecer en el video, la tarjeta se mantendra en Verde y te muestra cuando termina el plazo.',
      '2. Cuando llega la fecha de vencimiento (Rojo): La tarjeta cambia a Rojo y Vidoo revisa tu video cada 7 dias (o al instante si presionas «Revisar si sigue el link ahora») para ver si olvidaste borrar el enlace de la marca. Si sigue puesto, te enviamos un aviso amarillo aqui mismo para que no regales publicidad gratis.',
      '3. Cuando borres el enlace (Azul): Una vez que entres a tu video y elimines el enlace de la marca, regresa aqui y presiona «Ya quite el link de mi video». La tarjeta cambiara a Azul para indicar que ya terminaste con ese patrocinio y dejaras de recibir avisos.',
    ]);
    expect(fixture.nativeElement.querySelector('.contract-form')?.textContent).toContain(
      'Escribe el nombre de la marca tal como aparece en tu video o acuerdo',
    );
    expect(cards[0].querySelector('.contract-status-expired')?.textContent).toContain('Contrato vencido');
    expect(cards[0].classList.contains('contract-card-expired')).toBe(true);
    expect(cards[1].querySelector('.contract-status-completed')?.textContent).toContain('Seguimiento finalizado');
    expect(cards[1].classList.contains('contract-card-completed')).toBe(true);
    expect(cards[1].querySelector('.contract-actions button:not(.contract-delete)')).toBeNull();
    expect(cards[2].querySelector('.contract-status-active')?.textContent).toContain('Contrato vigente');
    expect(cards[2].classList.contains('contract-card-active')).toBe(true);
    expect(cards[0].querySelector('.contract-actions')?.textContent).toContain('Revisar si sigue el link ahora');
    for (const card of cards) {
      expect(card.querySelector('a')?.getAttribute('href')).toBe('https://youtu.be/abcdefghijk');
      expect(card.querySelector('a')?.textContent).toContain('Abrir video patrocinado');
      const studio = card.querySelector('.contract-studio');
      expect(studio?.getAttribute('href')).toBe('https://studio.youtube.com/video/abcdefghijk/edit');
      expect(studio?.getAttribute('target')).toBe('_blank');
      expect(studio?.getAttribute('rel')).toContain('noopener');
      expect(card.querySelector('.contract-delete')).not.toBeNull();
    }
    fixture.destroy();
  });

  it('creates YouTube Studio links only for valid YouTube video URLs', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    for (const url of [
      'https://youtu.be/abcdefghijk',
      'https://www.youtube.com/watch?v=abcdefghijk&t=2',
      'https://m.youtube.com/shorts/abcdefghijk',
      'https://youtube.com/embed/abcdefghijk',
      'https://youtube.com/live/abcdefghijk',
    ]) {
      expect(app.enlaceYouTubeStudio(url)).toBe('https://studio.youtube.com/video/abcdefghijk/edit');
    }
    for (const url of [
      null, '', 'not a url', 'https://youtube.com/watch?v=short',
      'https://youtube.com.evil.example/watch?v=abcdefghijk',
      'https://user:pass@youtube.com/watch?v=abcdefghijk',
      'https://tiktok.com/@creator/video/123',
    ]) {
      expect(app.enlaceYouTubeStudio(url)).toBeNull();
    }
    fixture.destroy();
  });

  it('does not show YouTube Studio for contracts from other platforms', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('contracts');
    if (!listener) throw new Error('Contracts listener missing');
    listener({ docs: [{
      id: 'tiktok', data: () => ({
        userId: 'user-1', brandName: 'Marca', campaignName: 'Campaña', amount: 100,
        startDate: Timestamp.fromDate(new Date('2025-01-01')),
        endDate: Timestamp.fromDate(new Date('2099-01-01')),
        linkOrNote: '', status: 'active', videoUrl: 'https://www.tiktok.com/@creator/video/123',
      }),
    }] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.contract-card')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.contract-studio')).toBeNull();
    fixture.destroy();
  });

  it('requests a contract review using the current user token and reports errors', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const wake = vi.spyOn(app, 'wakeBackendServer').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    vi.stubGlobal('fetch', fetchMock);
    await app.revisarContratoAhora('contract-1');
    expect(wake).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts/contract-1/review', expect.objectContaining({
      method: 'POST', headers: { Authorization: 'Bearer test-id-token' },
    }));
    expect(app.mensajeRevisionContrato).toContain('Revisión solicitada');
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, headers: new Headers() });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.revisarContratoAhora('contract-1');
    expect(app.errorRevisionContrato).toContain('HTTP 404');
    expect(app.mensajeRevisionContrato).toBe('');
    errorSpy.mockRestore();
    fixture.destroy();
  });

  it('should download the authenticated creator PDF report', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'Content-Type': 'application/pdf' }),
      blob: vi.fn().mockResolvedValue(new Blob(['%PDF-1.4 report'], { type: 'application/pdf' })),
    });
    vi.stubGlobal('fetch', fetchMock);
    const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const createObjectURLMock = vi.fn().mockReturnValue('blob:creator-report');
    const revokeObjectURLMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectURLMock,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectURLMock,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      await fixture.componentInstance.descargarReportePDF();
      expect(fetchMock).toHaveBeenCalledWith('/api/reports/pdf', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-id-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ videos: [] }),
      });
      expect(createObjectURLMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'application/pdf' }),
      );
      expect(clickSpy).toHaveBeenCalledOnce();
      expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:creator-report');
      expect(fixture.componentInstance.reportDownloadError).toBe('');
    } finally {
      if (originalCreateObjectURL) {
        Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
      } else {
        Reflect.deleteProperty(URL, 'createObjectURL');
      }
      if (originalRevokeObjectURL) {
        Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
      } else {
        Reflect.deleteProperty(URL, 'revokeObjectURL');
      }
      fixture.destroy();
    }
  });

  it('should display the report API error when PDF download fails', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: vi.fn().mockResolvedValue({ error: 'La sesión de usuario no es válida.' }),
      }),
    );

    await fixture.componentInstance.descargarReportePDF();

    expect(fixture.componentInstance.reportDownloadError).toContain('HTTP 401');
    expect(fixture.componentInstance.reportDownloadError).toContain(
      'La sesión de usuario no es válida.',
    );
    vi.unstubAllGlobals();
    fixture.destroy();
  });

  it('should start the first price scan through the authenticated API', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        id: 'price-request-1',
        status: 'activo',
        resultadoSemaforo: 'match',
        precioReal: 19.99,
        mensajeSemaforo: 'El precio se mantiene estable.',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    fixture.componentInstance.isSubscribed = true;
    fixture.componentInstance.watchdogUrl = 'https://www.amazon.com/dp/B000000000';
    fixture.componentInstance.watchdogExpectedPrice = '19.99';
    fixture.componentInstance.watchdogPlatform = 'Amazon';

    await fixture.componentInstance.enviarPrecioAlBot();

    expect(fetchMock).toHaveBeenCalledWith('/api/price-watchdog', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-id-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: 'https://www.amazon.com/dp/B000000000',
        expectedPrice: 19.99,
        store: 'Amazon',
      }),
    });
    expect(addDocMock).not.toHaveBeenCalled();
    expect(fixture.componentInstance.priceWatchdogResults).toEqual([
      expect.objectContaining({
        id: 'price-request-1',
        resultadoSemaforo: 'match',
        precioReal: 19.99,
      }),
    ]);
    expect(alertSpy).toHaveBeenCalledWith(
      '¡Monitoreo de precio activado y primer escaneo completado!',
    );
    expect(fixture.componentInstance.watchdogUrl).toBe('');
    expect(fixture.componentInstance.watchdogExpectedPrice).toBeNull();
    fixture.destroy();
  });

  it('should render price trend and recent history only for the current user', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const subscriptionListener = onSnapshotMock.mock.calls.find(
      ([reference]) => reference.name === 'mock-document',
    )?.[1] as unknown as (snapshot: {
      exists: () => boolean;
      data: () => Record<string, unknown>;
    }) => void;
    subscriptionListener({
      exists: () => true,
      data: () => ({ isPremium: true }),
    });
    const priceListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('solicitudes_precios');
    if (!priceListener) {
      throw new Error('Price Watchdog Firestore listener was not registered');
    }

    priceListener({
      docs: [
        {
          id: 'price-1',
          data: () => ({
            userId: 'user-1',
            urlVideo: 'https://shop.example/item',
            precioEsperado: 100,
            precioAnterior: 100,
            precioReal: 125,
            variacionPorcentual: 25,
            tendenciaPrecio: 'SUBIO',
            resultadoSemaforo: 'changed',
            mensajeSemaforo: 'El precio cambió.',
            historialPrecios: [
              {
                precio: 100,
                fecha: Timestamp.fromDate(new Date('2026-11-18T12:00:00Z')),
                tienda: 'Amazon',
              },
              {
                precio: 125,
                fecha: Timestamp.fromDate(new Date('2026-11-19T12:00:00Z')),
                tienda: 'Amazon',
              },
            ],
          }),
        },
        {
          id: 'other-user-price',
          data: () => ({
            userId: 'user-2',
            urlVideo: 'https://shop.example/private',
            precioReal: 999,
          }),
        },
      ],
    });
    fixture.detectChanges();

    const cards = fixture.nativeElement.querySelectorAll('.price-semaphore .semaphore-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]?.textContent).toContain('Precio actual:');
    expect(cards[0]?.textContent).toContain('125.00');
    expect(cards[0]?.textContent).toContain('Precio anterior / esperado:');
    expect(cards[0]?.textContent).toContain('100.00');
    expect(cards[0]?.textContent).toMatch(/Subió\s+25%/);
    expect(cards[0]?.textContent).toContain('Historial reciente (2)');
    expect(cards[0]?.textContent).toContain('Amazon');
    expect(cards[0]?.textContent).not.toContain('999.00');
    fixture.destroy();
  });

  it('should show the API error when the immediate price scan fails', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    fixture.componentInstance.isSubscribed = true;
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: vi.fn().mockResolvedValue({ error: 'Se requiere una suscripción Premium activa.' }),
    }));
    fixture.componentInstance.watchdogUrl = 'https://www.amazon.com/dp/B000000000';
    fixture.componentInstance.watchdogExpectedPrice = '19.99';

    await fixture.componentInstance.enviarPrecioAlBot();

    expect(alertSpy).toHaveBeenCalledWith(
      'No se pudo guardar la tarea: Se requiere una suscripción Premium activa.',
    );
    expect(fixture.componentInstance.watchdogUrl).toBe('https://www.amazon.com/dp/B000000000');
    fixture.destroy();
  });

  it('should show the Firebase error code when saving a contract fails', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const firebaseError = Object.assign(new Error('Missing or insufficient permissions.'), {
      code: 'permission-denied',
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.componentInstance.brandName = 'Acme';
    fixture.componentInstance.brandDealAmount = 100;
    fixture.componentInstance.brandDealStartDate = '2026-01-01';
    fixture.componentInstance.brandDealEndDate = '2099-12-01';
    fixture.componentInstance.brandDealVideoUrl = 'https://youtube.com/watch?v=abcdefghijk';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(firebaseError));

    await fixture.componentInstance.crearContrato();

    expect(fixture.componentInstance.brandDealError).toContain('permission-denied');
    expect(errorSpy).toHaveBeenCalledWith(
      'No se pudo guardar el contrato (permission-denied: Missing or insufficient permissions.):',
      firebaseError,
    );
    fixture.destroy();
  });

  it('should calculate the risk semaphore from completed audit results', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    app.auditErrors = [
      {
        id: 'safe-audit',
        collectionName: 'monitores',
        urlVideo: 'https://instagram.com/creator',
        errorMessage: '',
        status: 'PROCESADO',
        plataforma: 'instagram',
        resultadoLegal: 'SEGURO',
        enlacesRotos: 0,
      },
      {
        id: 'review-audit',
        collectionName: 'monitores',
        urlVideo: 'https://facebook.com/creator',
        errorMessage: '',
        status: 'WARNING',
        plataforma: 'facebook',
      },
      {
        id: 'danger-audit',
        collectionName: 'monitores',
        urlVideo: 'https://snapchat.com/creator',
        errorMessage: '',
        status: 'PROCESADO',
        plataforma: 'snapchat',
        resultadoLegal: 'RIESGO',
        enlacesRotos: 1,
      },
      {
        id: 'out-of-stock-audit',
        collectionName: 'monitores',
        urlVideo: 'https://youtube.com/watch?v=product',
        errorMessage: '',
        status: 'PROCESADO',
        plataforma: 'youtube',
        resultadoLegal: 'SEGURO',
        enlacesRotos: 0,
        enlacesAgotados: 1,
      },
      {
        id: 'pending-audit',
        collectionName: 'monitores',
        urlVideo: 'https://youtube.com/creator',
        errorMessage: '',
        status: 'PENDIENTE',
        plataforma: 'youtube',
      },
    ];

    fixture.changeDetectorRef.detectChanges();

    expect(app.totalSeguro).toBe(1);
    expect(app.totalRiesgo).toBe(1);
    expect(app.totalPeligro).toBe(2);
    fixture.destroy();
  });

  it('should delete a price-watch card after confirmation', async () => {
    const fixture = TestBed.createComponent(App);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    await fixture.componentInstance.eliminarTarjeta('price-request-1');

    expect(confirmSpy).toHaveBeenCalledWith('¿Estás seguro de que deseas eliminar este monitoreo?');
    expect(docMock).toHaveBeenCalledWith(
      { name: 'mock-db' },
      'solicitudes_precios',
      'price-request-1',
    );
    expect(deleteDocMock).toHaveBeenCalledWith({ name: 'mock-document' });
    fixture.destroy();
  });

  it('should delete an audit-error card from the monitors collection', async () => {
    const fixture = TestBed.createComponent(App);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fixture.componentInstance.auditErrors = [
      {
        id: 'audit-error-1',
        collectionName: 'monitores',
        urlVideo: 'https://www.tiktok.com/@creator/video/123',
        errorMessage: 'No se encontró el contenedor del video.',
        status: 'ERROR',
        plataforma: 'tiktok',
      },
    ];

    await fixture.componentInstance.eliminarTarjeta('audit-error-1');

    expect(docMock).toHaveBeenCalledWith({ name: 'mock-db' }, 'monitores', 'audit-error-1');
    expect(deleteDocMock).toHaveBeenCalledWith({ name: 'mock-document' });
    fixture.destroy();
  });

  it('should fall back to the API when Firestore rejects a price-watch deletion', async () => {
    const fixture = TestBed.createComponent(App);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    deleteDocMock.mockRejectedValueOnce(new Error('permission-denied'));
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    (fixture.componentInstance as unknown as { usuarioActual: unknown }).usuarioActual = {
      uid: 'user-1',
      getIdToken: vi.fn().mockResolvedValue('test-id-token'),
    };

    await fixture.componentInstance.eliminarTarjeta('price-request-1');

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/price-watchdog/price-request-1'),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(alertSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    fixture.destroy();
  });

  it('should explain blocked price extraction instead of calling the link broken', () => {
    const fixture = TestBed.createComponent(App);
    const base = {
      id: 'p1',
      userId: 'u',
      urlVideo: 'https://www.mercadolibre.com.mx/x/p/MLM1',
      precioEsperado: 1,
      historialPrecios: [],
      resultadoSemaforo: 'error' as const,
    };
    expect(
      fixture.componentInstance.esErrorDeLecturaDePrecio({
        ...base,
        mensajeSemaforo: 'No se pudo extraer el precio actual de mercado_libre.',
      }),
    ).toBe(true);
    expect(
      fixture.componentInstance.esErrorDeLecturaDePrecio({
        ...base,
        mensajeSemaforo: 'La página respondió 404.',
      }),
    ).toBe(false);
    fixture.destroy();
  });

  it('shows a scheduled retry badge only for active blocked monitors', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const listener = onSnapshotMock.mock.calls.find(
      ([reference]) => reference.name === 'mock-document',
    )?.[1] as unknown as (snapshot: {
      exists: () => boolean;
      data: () => Record<string, unknown>;
    }) => void;
    listener({ exists: () => true, data: () => ({ isPremium: true }) });
    const priceListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('solicitudes_precios');
    if (!priceListener) throw new Error('Price listener missing');
    priceListener({ docs: [
      { id: 'blocked', data: () => ({
        userId: 'user-1', urlVideo: 'https://amazon.com.mx/dp/B0BCFJMQ3B',
        status: 'activo', proximoChequeo: Timestamp.fromDate(new Date()),
        resultadoSemaforo: 'error', mensajeSemaforo: 'La tienda bloqueó la lectura automática del precio.',
      }) },
      { id: 'missing', data: () => ({
        userId: 'user-1', urlVideo: 'https://example.com/missing',
        status: 'activo', proximoChequeo: Timestamp.fromDate(new Date()),
        resultadoSemaforo: 'error', mensajeSemaforo: 'La página respondió 404.',
      }) },
    ] });
    fixture.detectChanges();
    const cards = fixture.nativeElement.querySelectorAll('.price-semaphore .semaphore-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('.semaphore-retry-badge')?.textContent).toContain('REINTENTO PROGRAMADO');
    expect(cards[0].textContent).toContain('el sistema seguirá reintentando automáticamente en segundo plano');
    expect(cards[0].classList.contains('semaphore-error')).toBe(false);
    expect(cards[1].classList.contains('semaphore-error')).toBe(true);
    expect(cards[1].querySelector('.semaphore-retry-badge')).toBeNull();
    expect(fixture.componentInstance.esReintentoPorBloqueo({
      id: 'inactive', userId: 'user-1', urlVideo: '', historialPrecios: [],
      status: 'cancelado', proximoChequeo: Timestamp.fromDate(new Date()),
      resultadoSemaforo: 'error', mensajeSemaforo: 'CAPTCHA',
    })).toBe(false);
    fixture.destroy();
  });

  it('should leave a price-watch card untouched when deletion is cancelled', async () => {
    const fixture = TestBed.createComponent(App);
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    await fixture.componentInstance.eliminarTarjeta('price-request-1');

    expect(docMock).not.toHaveBeenCalled();
    expect(deleteDocMock).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('should show a Google sign-in card when the user is not authenticated', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const authListener = onAuthStateChangedMock.mock.calls[0]?.[1] as
      ((user: unknown) => void) | undefined;

    if (!authListener) {
      throw new Error('Firebase Auth state listener was not registered');
    }

    authListener(null);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.auth-welcome h1')?.textContent).toContain(
      'Vidoo',
    );
    expect(fixture.nativeElement.querySelector('.auth-welcome')?.textContent).toContain(
      'Tus videos ganando dinero y sin multas',
    );
    expect(fixture.nativeElement.querySelector('.auth-welcome .sales-hero h2')?.textContent).toContain(
      'Deja de perder dinero en tus videos',
    );
    expect(fixture.nativeElement.querySelector('.google-login-button')?.textContent).toContain(
      'Continuar con Google',
    );
    expect(fixture.nativeElement.querySelector('.demo-login-button')?.textContent).toContain(
      'Entrar con Correo / Demo',
    );
    expect(fixture.nativeElement.querySelector('.google-login-note')?.textContent).toContain(
      'Recomendado: usa Google para guardar tu historial',
    );
    expect(fixture.nativeElement.querySelector('.demo-login-note')?.textContent).toContain(
      'al cerrar sesión pierdes el acceso a los datos de prueba',
    );
    expect(fixture.nativeElement.querySelector('.demo-login-note')?.textContent).toContain(
      'Los registros de prueba no se borran automáticamente',
    );
    expect(fixture.nativeElement.querySelector('.dashboard')).toBeNull();
    fixture.destroy();
  });

  it('should render the authenticated user profile and dashboard', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.dashboard')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.account-label')?.textContent).toContain(
      'Creator User',
    );
    expect(fixture.nativeElement.querySelector('.account-photo')?.getAttribute('src')).toBe(
      'https://example.com/avatar.png',
    );
    expect(fixture.nativeElement.querySelector('.logout-button')?.textContent).toContain(
      'Cerrar sesión',
    );
    expect(fixture.nativeElement.querySelector('.quick-guide-toggle')?.textContent).toContain(
      'Guía rápida / Cómo funciona',
    );
    const quickGuide = fixture.nativeElement.querySelector(
      '#dashboard-quick-guide',
    ) as HTMLElement | null;
    expect(quickGuide?.hidden).toBe(true);
    fixture.componentInstance.toggleQuickGuide();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#dashboard-quick-guide .guide-card')).toBeTruthy();
    expect(
      fixture.nativeElement.querySelectorAll('#dashboard-quick-guide .guide-how-to'),
    ).toHaveLength(2);
    expect(quickGuide?.querySelector('.guide-blue')?.textContent).toContain('¿Cómo se usa esta herramienta?');
    expect(quickGuide?.querySelector('.guide-amber')?.textContent).toContain('¿Cómo se usa esta herramienta?');
    fixture.componentInstance.toggleQuickGuide();
    fixture.detectChanges();
    expect(quickGuide?.hidden).toBe(true);
    fixture.destroy();
  });

  it('explains the two active tools before sign-in', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const authListener = onAuthStateChangedMock.mock.calls[0]?.[1] as ((user: unknown) => void) | undefined;
    if (!authListener) throw new Error('Firebase Auth state listener was not registered');
    authListener(null);
    fixture.detectChanges();
    const guide: HTMLElement = fixture.nativeElement.querySelector('.auth-welcome .product-guide');
    expect(guide.querySelectorAll('.guide-card')).toHaveLength(2);
    expect(guide.querySelector('.guide-card.guide-blue')).not.toBeNull();
    expect(guide.querySelector('.guide-card.guide-amber')).not.toBeNull();
    expect(guide.textContent).toContain('1. Revisa tus Videos');
    expect(guide.textContent).toContain('2. Control de Patrocinios');
    expect(guide.textContent).toContain('#publicidad');
    expect(guide.querySelectorAll('.guide-how-to ol li')).toHaveLength(6);
    fixture.destroy();
  });

  it('wakes the configured backend on panel entry, video submission and contract registration without waiting', async () => {
    const fetchMock = vi.fn((url: string) =>
      url === '/health' ? new Promise<Response>(() => {}) : Promise.resolve({ ok: true } as Response));
    vi.stubGlobal('fetch', fetchMock);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenLastCalledWith('/health', expect.objectContaining({
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    }));

    app.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }];
    await app.iniciarAuditoria();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(addDocMock).toHaveBeenCalledTimes(1);
    expect(app.mensajeVideos).toContain('45 segundos o más');

    app.brandName = 'Acme';
    app.brandDealAmount = 100;
    app.brandDealStartDate = '2026-01-01';
    app.brandDealEndDate = '2099-12-01';
    app.brandDealVideoUrl = 'https://youtu.be/abcdefghijk';
    await app.crearContrato();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock).toHaveBeenCalledWith('/api/contracts', expect.anything());
    expect(addDocMock).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('reports background wake failures only to the console and keeps submissions working', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }];
    await app.iniciarAuditoria();
    await Promise.resolve();
    expect(warn).toHaveBeenCalled();
    expect(addDocMock).toHaveBeenCalledOnce();
    expect(app.errorVideos).toBe('');
    expect(app.mensajeVideos).toContain('✓ Se enviaron 1 video');
    warn.mockRestore();
    fixture.destroy();
  });

  it('shows video analysis before sponsorships and the coming-soon price card', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const headings = Array.from(fixture.nativeElement.querySelectorAll('[data-dashboard-tool]')) as HTMLElement[];
    expect(headings.map((heading) => heading.dataset['dashboardTool'])).toEqual(['1', '2']);
    expect(headings[0].textContent).toContain('Revisa tus Videos');
    expect(headings[1].textContent).toContain('Control de Patrocinios');
    expect(headings[0].querySelector('.badge-blue')).not.toBeNull();
    expect(headings[1].querySelector('.badge-amber')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.price-coming-soon')?.textContent).toContain('PRÓXIMAMENTE');
    fixture.destroy();
  });

  it('should invoke Google sign-in and sign-out actions', async () => {
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginConGoogle();
    await fixture.componentInstance.logout();

    expect(signInWithPopupMock).toHaveBeenCalledOnce();
    expect(signInWithPopupMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ name: 'mock-auth' }),
    );
    expect(signInWithPopupMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ providerId: 'google.com' }),
    );
    const provider = signInWithPopupMock.mock.calls[0]?.[1] as GoogleAuthProvider;
    expect(provider).toBeInstanceOf(GoogleAuthProvider);
    expect(provider.getCustomParameters()).toEqual({ prompt: 'select_account' });
    expect(signOutMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'mock-auth' }));
    fixture.destroy();
  });

  it('should use Google popup sign-in directly', async () => {
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginConGoogle();

    expect(signInWithPopupMock).toHaveBeenCalledOnce();
    expect(signInWithPopupMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'mock-auth' }),
      expect.objectContaining({ providerId: 'google.com' }),
    );
    expect(signInWithRedirectMock).not.toHaveBeenCalled();
    expect(fixture.componentInstance.authError).toBe('');
    fixture.destroy();
  });

  it('falls back to redirect only when the popup is blocked', async () => {
    signInWithPopupMock.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginConGoogle();

    expect(signInWithRedirectMock).toHaveBeenCalledWith(
      authInstance,
      signInWithPopupMock.mock.calls[0]?.[1],
    );
    expect(fixture.componentInstance.authError).toBe('');
    warn.mockRestore();
    fixture.destroy();
  });

  it.each([
    { code: 'auth/popup-closed-by-user', message: '', expected: 'Cerraste la ventana de Google' },
    { code: 'auth/invalid-action-code', message: '', expected: 'No se pudo iniciar sesión con Google' },
    { code: 'auth/internal-error', message: 'The requested action is invalid', expected: 'No se pudo iniciar sesión con Google' },
  ])('does not redirect for popup error $code', async ({ code, message, expected }) => {
    signInWithPopupMock.mockRejectedValueOnce({ code, message });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginConGoogle();

    expect(signInWithRedirectMock).not.toHaveBeenCalled();
    expect(fixture.componentInstance.authError).toContain(expected);
    if (code !== 'auth/popup-closed-by-user') expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
    fixture.destroy();
  });

  it('reports an error if redirect sign-in cannot be started', async () => {
    signInWithPopupMock.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
    signInWithRedirectMock.mockRejectedValueOnce(new Error('Redirect failed'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginConGoogle();

    expect(fixture.componentInstance.authError).toContain('por redirección');
    expect(errorSpy).toHaveBeenCalledOnce();
    warn.mockRestore();
    errorSpy.mockRestore();
    fixture.destroy();
  });

  it('processes the redirect result on startup and observes the authenticated user', async () => {
    getRedirectResultMock.mockResolvedValueOnce({ user: authState.user });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(getRedirectResultMock).toHaveBeenCalledWith(authInstance);
    expect(fixture.componentInstance.usuarioActual?.uid).toBe('user-1');
    expect(fixture.componentInstance.authError).toBe('');
    fixture.destroy();
  });

  it('shows an error when the redirect result fails', async () => {
    getRedirectResultMock.mockRejectedValueOnce(new Error('Redirect result failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    authState.user = null;
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.authError).toContain('No se pudo completar');
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'No se pudo completar',
    );
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
    fixture.destroy();
  });

  it('should display a useful error when Google popup sign-in fails', async () => {
    signInWithPopupMock.mockRejectedValueOnce(new Error('Popup failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginConGoogle();

    expect(fixture.componentInstance.authError).toContain('acceso con Google esté habilitado');
    expect(errorSpy).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('should start a Firebase anonymous demo session', async () => {
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginDemo();

    expect(signInAnonymouslyMock).toHaveBeenCalledOnce();
    expect(signInAnonymouslyMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'mock-auth' }),
    );
    expect(fixture.componentInstance.authError).toBe('');
    fixture.destroy();
  });

  it('should explain when anonymous authentication is disabled', async () => {
    signInAnonymouslyMock.mockRejectedValueOnce(
      Object.assign(new Error('Anonymous auth disabled'), {
        code: 'auth/operation-not-allowed',
      }),
    );
    const fixture = TestBed.createComponent(App);

    await fixture.componentInstance.loginDemo();

    expect(fixture.componentInstance.authError).toContain('proveedor Anónimo');
    expect(fixture.componentInstance.isStartingDemoSession).toBe(false);
    fixture.destroy();
  });

  it('queues mixed video platforms in Firestore for the current user', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.videosEntrada = ['https://youtu.be/abcdefghijk', 'https://www.tiktok.com/@creator/video/123', 'https://www.instagram.com/reel/123'].map(url => ({ url }));
    await app.iniciarAuditoria();
    expect(addDocMock).toHaveBeenCalledTimes(3);
    expect(addDocMock.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ userId: 'user-1', url: 'https://youtu.be/abcdefghijk', plataforma: 'youtube', status: 'PENDIENTE', tipo: 'linkAuditor' }),
      expect.objectContaining({ userId: 'user-1', url: 'https://www.tiktok.com/@creator/video/123', plataforma: 'tiktok', status: 'PENDIENTE', tipo: 'linkAuditor' }),
      expect.objectContaining({ userId: 'user-1', url: 'https://www.instagram.com/reel/123', plataforma: 'instagram', status: 'PENDIENTE', tipo: 'linkAuditor' }),
    ]);
    expect(app.videosEntrada).toEqual([{ url: '' }]);
    expect(app.mensajeVideos).toContain('Se enviaron 3 videos a revisión');
    fixture.destroy();
  });

  it('adds and removes video fields and separates pasted links without discarding overflow', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.agregarVideo();
    expect(app.videosEntrada).toHaveLength(2);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'target', { value: document.createElement('input') });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'https://youtu.be/abcdefghijk https://youtu.be/abcdefghijl\nhttps://youtu.be/abcdefghijm' } });
    app.pegarVideos(paste as ClipboardEvent, 0);
    expect(app.videosEntrada.map(video => video.url)).toEqual([
      'https://youtu.be/abcdefghijk', 'https://youtu.be/abcdefghijl', 'https://youtu.be/abcdefghijm', '',
    ]);
    app.quitarVideo(1);
    expect(app.videosEntrada.map(video => video.url)).toEqual([
      'https://youtu.be/abcdefghijk', 'https://youtu.be/abcdefghijm', '',
    ]);
    const before = app.videosEntrada.map(video => video.url);
    app.actualizarVideo(0, Array.from({ length: 25 }, (_, n) => `https://example.com/${n}`).join(' '));
    expect(app.videosEntrada.map(video => video.url)).toEqual(before);
    expect(app.errorVideos).toContain('25 casillas por lote');
    while (app.videosEntrada.length < 25) app.agregarVideo();
    app.agregarVideo();
    expect(app.videosEntrada).toHaveLength(25);
    fixture.destroy();
  });

  it('accepts 25 videos per batch, allows subsequent batches, and rejects invalid input', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.videosEntrada = Array.from({ length: 25 }, (_, n) => ({ url: 'https://youtu.be/' + String(n).padStart(11, '0') }));
    await app.iniciarAuditoria();
    expect(addDocMock).toHaveBeenCalledTimes(25);
    expect(app.mensajeVideos).toContain('Se enviaron 25 videos');
    app.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }];
    await app.iniciarAuditoria();
    expect(addDocMock).toHaveBeenCalledTimes(26);
    expect(app.videosEntrada).toEqual([{ url: '' }]);
    vi.clearAllMocks();
    app.videosEntrada = Array.from({ length: 26 }, (_, n) => ({ url: 'https://youtu.be/' + String(n).padStart(11, '0') }));
    await app.iniciarAuditoria();
    expect(app.errorVideos).toContain('hasta 25');
    expect(addDocMock).not.toHaveBeenCalled();
    app.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }, { url: 'https://example.com/video' }];
    await app.iniciarAuditoria();
    expect(app.errorVideos).toContain('casilla #2');
    expect(addDocMock).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('splits adjacent URLs and identifies invalid field numbers', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'target', { value: document.createElement('input') });
    Object.defineProperty(paste, 'clipboardData', { value: {
      getData: () => 'https://youtu.be/abcdefghijkHTTPS://youtu.be/abcdefghijl https://youtu.be/short',
    } });
    app.pegarVideos(paste as ClipboardEvent, 0);
    expect(app.videosEntrada.map(video => video.url)).toEqual([
      'https://youtu.be/abcdefghijk', 'HTTPS://youtu.be/abcdefghijl', 'https://youtu.be/short',
    ]);
    await app.iniciarAuditoria();
    expect(app.errorVideos).toContain('casilla #3');
    expect([...app.casillasInvalidas]).toEqual([2]);
    expect(addDocMock).not.toHaveBeenCalled();
    app.actualizarVideo(2, 'https://youtu.be/abcdefghijm');
    expect(app.errorVideos).toBe('');
    expect(app.casillasInvalidas.size).toBe(0);
    await app.iniciarAuditoria();
    expect(addDocMock).toHaveBeenCalledTimes(3);
    expect(app.mensajeVideos).toContain('Se enviaron 3 videos');
    expect(app.videosEntrada).toEqual([{ url: '' }]);
    fixture.destroy();
  });

  it('splits adjacent URLs on input and keeps remaining invalid field numbers current', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const input = document.createElement('input');
    input.value = 'https://youtu.be/abcdefghijkhttps://youtu.be/abcdefghijl';
    app.escribirVideo(0, input);
    expect(app.videosEntrada.map(video => video.url)).toEqual([
      'https://youtu.be/abcdefghijk', 'https://youtu.be/abcdefghijl',
    ]);
    app.videosEntrada = [{ url: '' }, { url: 'https://example.com/a' }, { url: 'bad' }];
    await app.iniciarAuditoria();
    expect(app.errorVideos).toContain('#2, #3');
    app.actualizarVideo(1, 'https://youtu.be/abcdefghijk');
    expect(app.errorVideos).toContain('casilla #3');
    expect([...app.casillasInvalidas]).toEqual([2]);
    app.quitarVideo(0);
    expect(app.errorVideos).toContain('casilla #2');
    expect([...app.casillasInvalidas]).toEqual([1]);
    expect(addDocMock).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('keeps unsent links after partial failures', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    addDocMock.mockResolvedValueOnce({ id: 'one' }).mockRejectedValueOnce(new Error('permission-denied'));
    app.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }, { url: 'https://youtu.be/abcdefghijl' }];
    await app.iniciarAuditoria();
    expect(app.videosEntrada).toEqual([{ url: 'https://youtu.be/abcdefghijl' }]);
    expect(app.errorVideos).toContain('permission-denied');
    expect(app.mensajeVideos).toContain('Se enviaron 1 video');
    expect(errorSpy).toHaveBeenCalled();
    await app.iniciarAuditoria();
    expect(app.videosEntrada).toEqual([{ url: '' }]);
    fixture.destroy();
  });

  it('does not send a second batch while the first is running', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    let resolveWrite: ((value: { id: string }) => void) | undefined;
    addDocMock.mockImplementationOnce(() => new Promise(resolve => { resolveWrite = resolve; }));
    fixture.componentInstance.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }];
    const first = fixture.componentInstance.iniciarAuditoria();
    await fixture.componentInstance.iniciarAuditoria();
    expect(addDocMock).toHaveBeenCalledTimes(1);
    resolveWrite?.({ id: 'one' });
    await first;
    fixture.destroy();
  });

  it('requires an authenticated user to queue videos', async () => {
    authState.user = null;
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    fixture.componentInstance.videosEntrada = [{ url: 'https://youtu.be/abcdefghijk' }];
    await fixture.componentInstance.iniciarAuditoria();
    expect(addDocMock).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith('Inicia sesión antes de comenzar una auditoría.');
    fixture.destroy();
  });

  it('should render all Link Auditor monitor statuses from Firestore', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const auditListener = getSnapshotListener<{
      docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    }>('monitores');

    if (!auditListener) {
      throw new Error('Audit Firestore listener was not registered');
    }

    auditListener({
      docs: [
        {
          id: 'audit-1',
          data: () => ({
            userId: 'user-1',
            status: 'ERROR',
            tipo: 'linkAuditor',
            plataforma: 'instagram',
            url: 'https://example.com/not-a-video',
            mensajeError: 'URL de video no válida',
          }),
        },
        {
          id: 'audit-pending',
          data: () => ({
            userId: 'user-1',
            status: 'PENDIENTE',
            tipo: 'linkAuditor',
            plataforma: 'facebook',
            url: 'https://example.com/pending',
          }),
        },
        {
          id: 'audit-processed',
          data: () => ({
            userId: 'user-1',
            status: 'PROCESADO',
            tipo: 'linkAuditor',
            plataforma: 'snapchat',
            url: 'https://example.com/processed',
            resultadoLegal: 'SEGURO',
            enlacesTotales: 4,
            enlacesRotos: 0,
          }),
        },
        {
          id: 'audit-match',
          data: () => ({
            userId: 'user-1',
            status: 'MATCH',
            tipo: 'linkAuditor',
            plataforma: 'youtube',
            url: 'https://example.com/match',
          }),
        },
        {
          id: 'audit-changed',
          data: () => ({
            userId: 'user-1',
            status: 'CHANGED',
            tipo: 'linkAuditor',
            plataforma: 'tiktok',
            url: 'https://example.com/changed',
          }),
        },
        {
          id: 'audit-success',
          data: () => ({
            userId: 'user-1',
            status: 'success',
            tipo: 'linkAuditor',
            url: 'https://example.com/success',
          }),
        },
        {
          id: 'audit-warning',
          data: () => ({
            userId: 'user-1',
            status: 'warning',
            tipo: 'linkAuditor',
            url: 'https://example.com/warning',
          }),
        },
        {
          id: 'audit-danger',
          data: () => ({
            userId: 'user-1',
            status: 'danger',
            tipo: 'linkAuditor',
            url: 'https://example.com/danger',
          }),
        },
        {
          id: 'audit-processing',
          data: () => ({
            userId: 'user-1',
            status: 'PROCESANDO',
            tipo: 'linkAuditor',
            url: 'https://example.com/processing',
          }),
        },
        {
          id: 'audit-legal-risk',
          data: () => ({
            userId: 'user-1',
            status: 'PROCESADO',
            tipo: 'linkAuditor',
            plataforma: 'youtube',
            url: 'https://example.com/legal-risk',
            resultadoLegal: 'RIESGO',
            nivelRiesgo: 'ALTO',
            mensajeLegal:
              'Peligro de multa: el video menciona una marca pero no tiene aviso legal',
            sugerenciaLegal:
              'Añade #publicidad o #ad al inicio de la descripción del video.',
            enlacesTotales: 2,
            enlacesRotos: 0,
          }),
        },
        {
          id: 'audit-broken-links',
          data: () => ({
            userId: 'user-1',
            status: 'PROCESADO',
            tipo: 'linkAuditor',
            plataforma: 'tiktok',
            url: 'https://example.com/broken-links',
            resultadoLegal: 'SEGURO',
            enlacesTotales: 3,
            enlacesRotos: 1,
            enlacesAgotados: 2,
          }),
        },
        {
          id: 'audit-out-of-stock',
          data: () => ({
            userId: 'user-1',
            status: 'PROCESADO',
            tipo: 'linkAuditor',
            plataforma: 'youtube',
            url: 'https://example.com/out-of-stock',
            resultadoLegal: 'SEGURO',
            enlacesTotales: 1,
            enlacesRotos: 0,
            enlacesAgotados: 1,
          }),
        },
        {
          id: 'other-user-audit',
          data: () => ({
            userId: 'user-2',
            status: 'ERROR',
            tipo: 'linkAuditor',
            url: 'https://example.com/other-user',
          }),
        },
        {
          id: 'price-monitor',
          data: () => ({ status: 'PENDIENTE', tipo: 'priceWatchdog' }),
        },
      ],
    });
    fixture.detectChanges();

    const cards = fixture.nativeElement.querySelectorAll('.audit-error-card');
    expect(cards).toHaveLength(12);
    expect(cards[0]?.textContent).toContain('No se pudo completar la revisión');
    expect(cards[0]?.textContent).toContain('URL de video no válida');
    expect(cards[0]?.textContent).toContain('Instagram');
    expect(cards[1]?.textContent).toContain('Esperando revisión');
    expect(cards[1]?.textContent).toContain('Facebook');
    expect(cards[2]?.textContent).toContain('Revisión terminada');
    expect(cards[2]?.textContent).toContain('Snapchat');
    expect(cards[2]?.textContent).toContain('Enlaces encontrados en la descripción: 4');
    expect(cards[2]?.textContent).toContain('Enlaces rotos: 0');
    expect(cards[2]?.textContent).toContain('Sin riesgo legal detectado');
    expect(cards[8]?.textContent).toContain('Auditoría en proceso');
    expect(cards[9]?.textContent).toContain('Posible riesgo de multa');
    expect(cards[9]?.textContent).toContain(
      'Peligro de multa: el video menciona una marca pero no tiene aviso legal',
    );
    expect(cards[9]?.textContent).toContain(
      'Añade #publicidad o #ad al inicio de la descripción del video.',
    );
    expect(cards[10]?.textContent).toContain(
      'Productos agotados: 2 — estás perdiendo comisiones',
    );
    expect(cards[11]?.textContent).toContain(
      'Productos agotados: 1 — estás perdiendo comisiones',
    );
    expect(cards[3]?.textContent).toContain('Sin cambios');
    expect(cards[3]?.textContent).toContain('YouTube');
    expect(cards[4]?.textContent).toContain('Hay cambios');
    expect(cards[4]?.textContent).toContain('TikTok');
    expect(fixture.componentInstance.enlacesCorrectos).toBe(1);
    expect(fixture.componentInstance.patrociniosVencen).toBe(1);
    expect(fixture.componentInstance.riesgoMulta).toBe(4);
    expect(fixture.componentInstance.totalPeligro).toBe(4);
    expect(cards.item(11)?.textContent).not.toContain('other-user');
    fixture.destroy();
  });

  it('should calculate dashboard metrics from the current user scan history', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    app.isSubscribed = true;

    app.updateDashboardMetrics([
      {
        userId: 'user-1',
        links: [{ status: 'roto' }, { statusCode: 404 }, { status: 'ok' }],
        legalRisk: true,
        triggerPriceAlert: true,
      },
      {
        userId: 'user-1',
        brokenLinks: 2,
        resultadoLegal: 'RIESGO',
        triggerPriceAlert: false,
      },
      {
        userId: 'user-2',
        links: [{ status: '404' }],
        legalRisk: true,
        triggerPriceAlert: true,
      },
    ]);

    expect(app.brokenLinksCount).toBe(4);
    expect(app.legalInfractionsCount).toBe(2);
    expect(app.priceAlertsCount).toBe(1);
    fixture.detectChanges();
    const metrics = fixture.nativeElement.querySelector('.dashboard-metrics')?.textContent;
    expect(metrics).toContain('4');
    expect(metrics).toContain('Enlaces rotos');
    expect(metrics).toContain('Posibles riesgos legales');
    expect(metrics).toContain('Alertas de precio');
    fixture.destroy();
  });

  it('should keep premium features locked without a real subscription', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    expect(docMock).toHaveBeenCalledWith({ name: 'mock-db' }, 'users', 'user-1');
    expect(fixture.componentInstance.hasPremiumAccess).toBe(false);
    expect(fixture.nativeElement.querySelector('.price-watchdog-box')).toBeNull();
    expect(
      (fixture.nativeElement.querySelector('.report-button') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(fixture.nativeElement.querySelector('.premium-upsell')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.price-coming-soon')).not.toBeNull();

    const subscriptionListener = onSnapshotMock.mock.calls.find(
      ([reference]) => reference.name === 'mock-document',
    )?.[1] as unknown as (snapshot: {
      exists: () => boolean;
      data: () => Record<string, unknown>;
    }) => void;
    subscriptionState.status = 'active';
    subscriptionState.isPremium = false;
    subscriptionListener({
      exists: () => true,
      data: () => ({ isPremium: false, subscriptionStatus: 'active' }),
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.isSubscribed).toBe(true);
    expect(fixture.nativeElement.querySelector('.price-watchdog-box')).toBeNull();
    expect(fixture.nativeElement.querySelector('.price-coming-soon')).not.toBeNull();
    expect(
      (fixture.nativeElement.querySelector('.report-button') as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(fixture.nativeElement.querySelector('.premium-upsell')).toBeNull();
    expect(fixture.nativeElement.querySelector('.dashboard-metrics')).not.toBeNull();
    fixture.destroy();
  });

  it('grants the admin premium UI independently of the subscription and allows plan simulation', () => {
    authState.user = {
      ...authState.user,
      email: 'ABRAHAMTORRESV14@GMAIL.COM',
    };
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    expect(fixture.componentInstance.isSubscribed).toBe(false);
    expect(fixture.componentInstance.isAdminUser).toBe(true);
    expect(fixture.componentInstance.hasPremiumAccess).toBe(true);
    expect(fixture.componentInstance.previewPremiumOverride).toBeNull();
    expect(fixture.nativeElement.querySelector('.premium-upsell')).toBeNull();
    expect(fixture.nativeElement.querySelector('.dashboard-metrics')).not.toBeNull();
    expect(
      (fixture.nativeElement.querySelector('.report-button') as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(collectionMock).toHaveBeenCalledWith(
      { name: 'mock-db' },
      'solicitudes_precios',
    );

    const previewToggle = fixture.nativeElement.querySelector(
      '.preview-mode-toggle',
    ) as HTMLButtonElement;
    previewToggle.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.previewPremiumOverride).toBe(true);
    expect(fixture.componentInstance.isSubscribed).toBe(false);
    expect(fixture.componentInstance.hasPremiumAccess).toBe(true);
    expect(fixture.componentInstance.displayedPlan).toBe('creator');
    expect(fixture.nativeElement.querySelector('.premium-upsell')).toBeNull();

    previewToggle.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.previewPremiumOverride).toBe(true);
    expect(fixture.componentInstance.displayedPlan).toBe('pro');
    expect(fixture.nativeElement.querySelector('.premium-upsell')).toBeNull();
    expect((fixture.nativeElement.querySelector('.report-button') as HTMLButtonElement).disabled).toBe(false);
    previewToggle.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.displayedPlan).toBe('free');
    expect(fixture.componentInstance.previewPremiumOverride).toBe(false);
    fixture.destroy();
  });

  it('keeps admin UI access before and after a subscription listener error', () => {
    authState.user = { ...authState.user, email: 'abrahamtorresv14@gmail.com' };
    onSnapshotMock.mockImplementationOnce(() => vi.fn());
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    expect(fixture.componentInstance.hasPremiumAccess).toBe(true);
    expect(fixture.nativeElement.querySelector('.premium-upsell')).toBeNull();
    const subscriptionError = onSnapshotMock.mock.calls.find(
      ([reference]) => reference.name === 'mock-document',
    )?.[2];
    expect(subscriptionError).toBeDefined();
    subscriptionError?.(new Error('Firestore unavailable'));
    fixture.detectChanges();

    expect(fixture.componentInstance.isSubscribed).toBe(false);
    expect(fixture.componentInstance.hasPremiumAccess).toBe(true);
    expect(fixture.nativeElement.querySelector('.premium-upsell')).toBeNull();
    expect(consoleError).toHaveBeenCalled();
    fixture.destroy();
    consoleError.mockRestore();
  });

  it('paginates filtered YouTube audit videos in groups of 50', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.massAuditReport = {
      analyzed: 51,
      healthy: 51,
      broken: 0,
      withoutDisclosure: 0,
      items: Array.from({ length: 51 }, (_, index) => ({
        url: `https://www.youtube.com/watch?v=${String(index).padStart(11, '0')}`,
        title: `Video ${index + 1}`,
        publishedAt: `2026-12-${String((index % 28) + 1).padStart(2, '0')}T12:00:00.000Z`,
        legalRisk: false,
        error: null,
        links: [],
      })),
    };

    expect(app.pageSize).toBe(50);
    expect(app.startIndexAuditoria).toBe(1);
    expect(app.endIndexAuditoria).toBe(50);
    expect(app.videosAuditoriaPagina).toHaveLength(50);
    app.siguientePaginaAuditoria();
    expect(app.currentPage).toBe(2);
    expect(app.startIndexAuditoria).toBe(51);
    expect(app.endIndexAuditoria).toBe(51);
    expect(app.videosAuditoriaPagina).toHaveLength(1);
    fixture.destroy();
  });

  it('removes one monitored source through the authenticated API', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const source = {
      id: 'manual-channel',
      kind: 'channel' as const,
      urls: ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'],
      automatic: false,
      report: { analyzed: 1, healthy: 1, broken: 0, withoutDisclosure: 0, items: [] },
      nextPageToken: null,
      auditedVideoIds: [],
      channelId: 'UCabcdefghijklmnopqrstuv',
      updatedAt: Timestamp.now(),
    };
    app.monitoredSources = [source];
    app.massAuditReport = source.report;
    app.massAuditInput = source.urls.join('\n');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await app.quitarFuenteGuardada(source);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sources/manual-channel',
      expect.objectContaining({
        method: 'DELETE',
        headers: { Authorization: 'Bearer test-id-token' },
      }),
    );
    expect(app.monitoredSources).toHaveLength(0);
    expect(app.massAuditReport).toBeNull();
    fixture.destroy();
  });

  it('clears all monitored sources after confirmation', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.monitoredSources = [{
      id: 'source-a',
      kind: 'batch',
      urls: ['https://www.youtube.com/watch?v=abcdefghijk'],
      automatic: false,
      report: { analyzed: 1, healthy: 1, broken: 0, withoutDisclosure: 0, items: [] },
      nextPageToken: null,
      auditedVideoIds: [],
      channelId: null,
      updatedAt: Timestamp.now(),
    }];
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await app.quitarTodasFuentesGuardadas();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sources',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(app.monitoredSources).toHaveLength(0);
    expect(app.massAuditReport).toBeNull();
    fixture.destroy();
  });

  it('shows useful social statuses and can accept a manual description', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const deleted = {
      url: 'https://www.tiktok.com/@creator/video/123',
      status: 'not_found' as const,
      legalRisk: null,
      error: 'Video o publicación eliminada (404)',
      links: [],
    };
    const protectedItem = {
      ...deleted,
      status: 'protected_active' as const,
      error: 'Enlace activo protegido',
    };

    expect(app.textoEstadoSocial(deleted)).toBe(
      'Video o publicación eliminada (404) · Ya no está disponible',
    );
    expect(app.textoEstadoSocial(protectedItem)).toBe(
      'Enlace de publicación activo · La red social oculta la descripción sin sesión',
    );
    app.abrirDescripcionManual(protectedItem);
    app.manualDescriptionText =
      'Patrocinado por https://shop.example/item #publicidad';
    void app.revisarDescripcionManual(protectedItem);
    expect(protectedItem.status).toBeUndefined();
    expect(protectedItem.links).toEqual([
      { url: 'https://shop.example/item', status: 'desconocido' },
    ]);
    fixture.destroy();
  });

  it('hides and prevents plan simulation for ordinary users, even after an admin session', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    expect(app.isAdminUser).toBe(false);
    expect(app.hasPremiumAccess).toBe(false);
    expect(fixture.nativeElement.querySelector('.preview-mode-toggle')).toBeNull();
    app.togglePremiumPreview();
    expect(app.previewPremiumOverride).toBeNull();
    app.previewPremiumOverride = true;
    expect(app.showPremiumFeatures).toBe(false);
    fixture.destroy();
  });

  it('cycles the admin preview through free, creator, and pro', () => {
    authState.user = { ...authState.user, email: 'abrahamtorresv14@gmail.com' };
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;

    expect(app.displayedPlan).toBe('free');
    app.togglePremiumPreview();
    expect(app.displayedPlan).toBe('creator');
    app.togglePremiumPreview();
    expect(app.displayedPlan).toBe('pro');
    expect(app.limiteMensualVideosVidoo).toBe(Number.POSITIVE_INFINITY);
    app.togglePremiumPreview();
    expect(app.displayedPlan).toBe('free');
    fixture.destroy();
  });

  it('resets the admin preview when the authenticated account changes', () => {
    authState.user = { ...authState.user, email: 'abrahamtorresv14@gmail.com' };
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    app.togglePremiumPreview();
    const authListener = onAuthStateChangedMock.mock.calls[0]?.[1];
    authListener?.({ uid: 'user-2', email: 'other@example.com' });
    fixture.detectChanges();
    expect(app.isAdminUser).toBe(false);
    expect(app.previewPremiumOverride).toBeNull();
    expect(app.hasPremiumAccess).toBe(false);
    expect(fixture.nativeElement.querySelector('.preview-mode-toggle')).toBeNull();
    fixture.destroy();
  });

  it('should analyze legal disclosure descriptions through the authenticated API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        legalRisk: true,
        mensajeLegal: 'Peligro de multa: el video menciona una marca pero no tiene aviso legal',
        sugerenciaLegal: 'Agrega #publicidad',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.legalDescription = 'Gracias a Acme por este producto.';

    await component.analizarCumplimientoLegal();
    fixture.detectChanges();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/disclosures\/analyze$/),
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-id-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ description: 'Gracias a Acme por este producto.' }),
      }),
    );
    expect(component.legalDisclosureResult?.legalRisk).toBe(true);
    expect(component.totalPeligro).toBe(1);
    expect(component.legalDisclosureResult?.sugerenciaLegal).toContain('#publicidad');
    fixture.destroy();
  });

  it('should stop legal analysis and show an error when the request times out', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.legalDescription = 'Gracias a Acme por este producto.';
    const analysis = component.analizarCumplimientoLegal();
    await vi.advanceTimersByTimeAsync(15_000);
    await analysis;

    expect(component.isAnalyzingLegal).toBe(false);
    expect(component.legalAnalysisError).toContain('El análisis tardó demasiado');
    vi.useRealTimers();
    fixture.destroy();
  });

  it('should grant premium access when Firestore marks the user premium', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const subscriptionListener = onSnapshotMock.mock.calls.find(
      ([reference]) => reference.name === 'mock-document',
    )?.[1] as unknown as (snapshot: {
      exists: () => boolean;
      data: () => Record<string, unknown>;
    }) => void;

    subscriptionListener({
      exists: () => true,
      data: () => ({ isPremium: true, subscriptionStatus: 'inactive' }),
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.isSubscribed).toBe(true);
    expect(fixture.componentInstance.hasPremiumAccess).toBe(true);
    expect(fixture.nativeElement.querySelector('.price-watchdog-box')).toBeNull();
    fixture.destroy();
  });

  it('should report a controlled error when checkout cannot be started', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: vi.fn().mockResolvedValue({ error: 'Se requiere priceId o configurar STRIPE_PRICE_ID.' }),
    });

    vi.stubGlobal('fetch', fetchMock);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await fixture.componentInstance.initiateSubscription();
    fixture.detectChanges();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/stripe/create-checkout-session',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test-id-token',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ plan: 'creator' }),
      }),
    );
    expect(fixture.componentInstance.isSubscribing).toBe(false);
    expect(fixture.componentInstance.subscriptionError).toContain('STRIPE_PRICE_ID');
    expect(errorSpy).toHaveBeenCalled();

    vi.unstubAllGlobals();
    fixture.destroy();
  });

  it('sends the selected Pro plan to checkout', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false, status: 400, headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => ({ error: 'Pago no disponible.' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await fixture.componentInstance.initiateSubscription('pro');
    expect(fetchMock).toHaveBeenCalledWith('/api/stripe/create-checkout-session',
      expect.objectContaining({ body: JSON.stringify({ plan: 'pro' }) }));
    error.mockRestore();
    fixture.destroy();
  });

  it('should display the Stripe API error returned by the backend', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: vi.fn().mockResolvedValue({
          error: 'No such price: price_invalid. Check STRIPE_PRICE_ID.',
        }),
      }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await fixture.componentInstance.initiateSubscription();
    fixture.detectChanges();

    expect(fixture.componentInstance.subscriptionError).toContain(
      'No such price: price_invalid. Check STRIPE_PRICE_ID.',
    );
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'No such price: price_invalid. Check STRIPE_PRICE_ID.',
    );
    fixture.destroy();
  });

  it('starts checkout from plan buttons when admin simulates the free view and shows loading/error states', async () => {
    authState.user = {
      uid: 'admin-1',
      displayName: 'Abraham',
      email: 'abrahamtorresv14@gmail.com',
      photoURL: null,
      getIdToken: vi.fn().mockResolvedValue('admin-id-token'),
    };
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const previewToggle = fixture.nativeElement.querySelector(
      '.preview-mode-toggle',
    ) as HTMLButtonElement;
    previewToggle.click();
    previewToggle.click();
    previewToggle.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.displayedPlan).toBe('free');

    let resolveFetch!: (value: unknown) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('.premium-upsell .plan-alert-button'),
    ) as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toContain('Elegir Creador');
    expect(buttons[1].textContent).toContain('Elegir Pro');

    buttons[1].click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.componentInstance.isStartingCheckout).toBe(true);
    expect(fixture.componentInstance.isSubscribing).toBe(true);
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[1].disabled).toBe(true);
    expect(buttons[1].textContent).toContain('Conectando con pago seguro...');

    resolveFetch({
      ok: false,
      status: 503,
      headers: new Headers({ 'Content-Type': 'text/plain' }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/stripe/create-checkout-session',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ plan: 'pro' }),
      }),
    );
    expect(fixture.componentInstance.isStartingCheckout).toBe(false);
    expect(fixture.componentInstance.isSubscribing).toBe(false);
    expect(fixture.componentInstance.subscriptionError).toContain('servidor de pagos');

    const networkFetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', networkFetchMock);
    buttons[0].click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(networkFetchMock).toHaveBeenCalledWith(
      '/api/stripe/create-checkout-session',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ plan: 'creator' }),
      }),
    );
    expect(fixture.componentInstance.subscriptionError).toContain(
      'No pudimos conectar con el servidor de pagos.',
    );

    errorSpy.mockRestore();
    vi.unstubAllGlobals();
    fixture.destroy();
  });

});
