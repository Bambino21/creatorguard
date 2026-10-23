import { TestBed } from '@angular/core/testing';
import { App } from './app';

const { addDocMock, collectionMock, getDocsMock, limitMock, orderByMock, queryMock } = vi.hoisted(
  () => ({
    addDocMock: vi.fn(),
    collectionMock: vi.fn(),
    getDocsMock: vi.fn(),
    limitMock: vi.fn(),
    orderByMock: vi.fn(),
    queryMock: vi.fn(),
  }),
);

vi.mock('firebase/firestore', async (importOriginal) => {
  const firestore = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...firestore,
    addDoc: addDocMock,
    collection: collectionMock,
    getDocs: getDocsMock,
    limit: limitMock,
    orderBy: orderByMock,
    query: queryMock,
  };
});

describe('App', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    collectionMock.mockReturnValue({ name: 'mock-collection' });
    limitMock.mockReturnValue({ limit: 1 });
    orderByMock.mockReturnValue({ orderBy: ['timestamp', 'desc'] });
    queryMock.mockReturnValue({ name: 'mock-query' });
    addDocMock.mockResolvedValue({ id: 'request-1' });
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the CreatorGuard dashboard and its risk indicators', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('CreatorGuard Suite');
    expect(compiled.querySelector('#risk-title')?.textContent).toContain(
      'Semáforo de Riesgo Legal',
    );
    expect(compiled.querySelectorAll('.risk-card')).toHaveLength(3);
    expect(
      Array.from(compiled.querySelectorAll('.risk-count')).map((count) =>
        count.textContent?.trim(),
      ),
    ).toEqual(['0', '0', '0']);
    expect(compiled.querySelector('.risk-card[style*="background: #effaf4"]')).toBeTruthy();
    expect(compiled.querySelector('.risk-card[style*="background: #fff9e9"]')).toBeTruthy();
    expect(compiled.querySelector('.risk-card[style*="background: #fff1f1"]')).toBeTruthy();
    expect(compiled.querySelector('button')?.textContent).toContain(
      'Iniciar Nueva Auditoría de Canales',
    );
    const videoUrlInput = compiled.querySelector('input');
    expect(videoUrlInput?.getAttribute('placeholder')).toBe(
      'Pega aquí la URL del video de YouTube o TikTok...',
    );

    if (!videoUrlInput) {
      throw new Error('Video URL input was not rendered');
    }

    videoUrlInput.value = 'https://youtu.be/example';
    videoUrlInput.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(fixture.componentInstance.urlVideo).toBe('https://youtu.be/example');
  });

  it('should load and log audit documents when the button is clicked', async () => {
    const fixture = TestBed.createComponent(App);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const documentData = {
      channelUrl: 'https://example.com/channel',
      links: ['https://example.com/one', 'https://example.com/two'],
      hasErrors: true,
      legalRisk: true,
    };
    const documents = [{ id: 'scan-1', data: () => documentData }];
    getDocsMock.mockResolvedValue({ docs: documents });

    fixture.detectChanges();
    await fixture.componentInstance.iniciarAuditoria();
    fixture.detectChanges();

    expect(logSpy).toHaveBeenCalledWith('Botón presionado de forma exitosa');
    expect(collectionMock).toHaveBeenCalledWith(expect.anything(), 'solicitudes_auditoria');
    expect(addDocMock).toHaveBeenCalledWith(collectionMock.mock.results[0]?.value, {
      urlVideo: '',
      fecha: expect.any(Date),
      status: 'pendiente',
    });
    expect(logSpy).toHaveBeenCalledWith(
      'Solicitud de auditoría guardada con éxito en Firestore:',
      'request-1',
    );
    const scansHistoryCollection = collectionMock.mock.results[1]?.value;
    expect(collectionMock).toHaveBeenCalledWith(expect.anything(), 'scans_history');
    expect(orderByMock).toHaveBeenCalledWith('timestamp', 'desc');
    expect(limitMock).toHaveBeenCalledWith(1);
    expect(queryMock).toHaveBeenCalledWith(
      scansHistoryCollection,
      orderByMock.mock.results[0]?.value,
      limitMock.mock.results[0]?.value,
    );
    expect(getDocsMock).toHaveBeenCalledWith(queryMock.mock.results[0]?.value);
    expect(logSpy).toHaveBeenCalledWith('Documento encontrado:', 'scan-1', documentData);
    expect(fixture.componentInstance.enlacesCorrectos).toBe(2);
    expect(fixture.componentInstance.patrociniosVencer).toBe(0);
    expect(fixture.componentInstance.riesgoMulta).toBe(1);
    expect(fixture.nativeElement.querySelectorAll('.risk-count')[0].textContent).toBe('2');
    expect(fixture.nativeElement.querySelectorAll('.risk-count')[1].textContent).toBe('0');
    expect(fixture.nativeElement.querySelectorAll('.risk-count')[2].textContent).toBe('1');

    const latestDocument = { id: 'scan-3', data: () => ({ links: [], hasErrors: false }) };
    getDocsMock.mockResolvedValue({ docs: [latestDocument] });
    await fixture.componentInstance.iniciarAuditoria();

    expect(fixture.componentInstance.enlacesCorrectos).toBe(0);
    expect(fixture.componentInstance.patrociniosVencer).toBe(0);
    expect(fixture.componentInstance.riesgoMulta).toBe(0);
    expect(fixture.componentInstance.mostrarAlertaUpgrade).toBe(false);
    expect(fixture.nativeElement.querySelector('.plan-alert')).toBeNull();
  });

  it('should block audits and show an alert when the plan video limit is reached', async () => {
    const fixture = TestBed.createComponent(App);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fixture.componentInstance.videosMonitoreados = fixture.componentInstance.limiteVideos;

    await fixture.componentInstance.iniciarAuditoria();
    fixture.detectChanges();

    expect(warnSpy).toHaveBeenCalledWith(
      'Límite de plan alcanzado. Haz un Upgrade a Pro para auditar más videos',
    );
    expect(fixture.componentInstance.mostrarAlertaUpgrade).toBe(true);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Mejora tu plan a Pro o Agencia para desbloquear más videos y seguir auditando.',
    );
    expect(fixture.nativeElement.querySelector('.plan-alert-button')?.textContent).toContain(
      'Ver Planes de Suscripción',
    );
    expect(addDocMock).not.toHaveBeenCalled();
    expect(getDocsMock).not.toHaveBeenCalled();
  });
});
