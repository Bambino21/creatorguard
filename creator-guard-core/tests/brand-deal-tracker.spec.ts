import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkExpiredContracts,
  completeExpiredContractReview,
} from '../brand-deal-tracker';
import { NotificationService } from '../services/notification-service';

const mocks = vi.hoisted(() => {
  const state: { contractDocs: unknown[]; monitorDocs: unknown[] } = {
    contractDocs: [],
    monitorDocs: [],
  };
  const contractWhereMock = vi.fn();
  const contractGetMock = vi.fn();
  const monitorWhereMock = vi.fn();
  const alertAddMock = vi.fn();
  const batchUpdateMock = vi.fn();
  const batchCreateMock = vi.fn();
  const transactionUpdateMock = vi.fn();
  const transactionCreateMock = vi.fn();
  const monitorDocMock = vi.fn();
  const batchCommitMock = vi.fn();
  const contractQuery = { where: contractWhereMock, get: contractGetMock };
  const batch = { update: batchUpdateMock, create: batchCreateMock, commit: batchCommitMock };
  const dbMock = {
    collection: vi.fn((name: string) => {
      if (name === 'contracts') {
        return contractQuery;
      }
      if (name === 'monitores') {
        return { where: monitorWhereMock, doc: monitorDocMock };
      }
      return { add: alertAddMock };
    }),
    batch: vi.fn(() => batch),
    runTransaction: vi.fn((callback) => callback({
      get: vi.fn(async (ref: { id: string }) => {
        const document = state.contractDocs.find(
          (entry) => (entry as { id: string }).id === ref.id,
        ) as ReturnType<typeof makeDocument> | undefined;
        return { exists: !!document, data: () => document?.data() };
      }),
      update: transactionUpdateMock,
      create: transactionCreateMock,
    })),
  };
  return {
    state,
    contractWhereMock,
    contractGetMock,
    monitorWhereMock,
    alertAddMock,
    batchUpdateMock,
    batchCreateMock,
    transactionUpdateMock,
    transactionCreateMock,
    monitorDocMock,
    batchCommitMock,
    dbMock,
  };
});

function makeDocument(id: string, values: Record<string, unknown>, ref = { id }) {
  return {
    id,
    ref,
    get: (field: string) => values[field],
    data: () => values,
  };
}

describe('checkExpiredContracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.contractDocs = [];
    mocks.state.monitorDocs = [];
    mocks.contractWhereMock.mockReturnThis();
    mocks.contractGetMock.mockImplementation(async () => ({ docs: mocks.state.contractDocs }));
    mocks.monitorWhereMock.mockImplementation((field: string, operator: string, userId: string) => ({
      get: async () => ({
        docs: mocks.state.monitorDocs.filter((document) => {
          const data = (document as ReturnType<typeof makeDocument>).data();
          return field === 'userId' && operator === '==' && data['userId'] === userId;
        }),
      }),
    }));
    mocks.batchCommitMock.mockResolvedValue(undefined);
    mocks.monitorDocMock.mockReturnValue({ id: 'new-monitor-1' });
    mocks.alertAddMock.mockResolvedValue({ id: 'alert-1' });
    NotificationService.configureFirestore(mocks.dbMock as never);
  });

  it('queues the exact registered video even without an existing audit', async () => {
    const ref = { id: 'contract-video' };
    mocks.state.contractDocs = [
      makeDocument('contract-video', {
        userId: 'creator-1',
        brandName: 'Acme',
        status: 'active',
        endDate: new Date(Date.now() - 60_000),
        videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
      }, ref),
    ];

    await expect(checkExpiredContracts(mocks.dbMock as never)).resolves.toBe(1);

    expect(mocks.transactionCreateMock).toHaveBeenCalledWith(
      { id: 'new-monitor-1' },
      expect.objectContaining({
        userId: 'creator-1',
        url: 'https://www.youtube.com/watch?v=abcdefghijk',
        tipo: 'linkAuditor',
        status: 'PENDIENTE',
        recheckEnabled: false,
        contratosPendientesRevision: ['contract-video'],
      }),
    );
    expect(mocks.transactionUpdateMock).toHaveBeenCalledWith(ref, expect.objectContaining({
      status: 'pending',
      revisionMonitorId: 'new-monitor-1',
    }));
    expect(mocks.alertAddMock).not.toHaveBeenCalled();
    expect(mocks.batchCommitMock).not.toHaveBeenCalled();
  });

  it('does not enqueue a second audit while the registered video is being processed', async () => {
    mocks.state.contractDocs = [makeDocument('contract-video', {
      userId: 'creator-1',
      brandName: 'Acme',
      endDate: new Date(Date.now() - 60_000),
      status: 'pending',
      videoUrl: 'https://youtube.com/watch?v=abcdefghijk',
      revisionMonitorId: 'monitor-1',
    })];
    mocks.state.monitorDocs = [makeDocument('monitor-1', {
      userId: 'creator-1',
      tipo: 'linkAuditor',
      status: 'PROCESANDO',
      url: 'https://youtube.com/watch?v=abcdefghijk',
    })];
    await checkExpiredContracts(mocks.dbMock as never);
    expect(mocks.batchCreateMock).not.toHaveBeenCalled();
    expect(mocks.batchUpdateMock).not.toHaveBeenCalled();
  });

  it('does not create an audit if another worker has already assigned one', async () => {
    const data = {
      userId: 'creator-1',
      brandName: 'Acme',
      status: 'active',
      endDate: new Date(Date.now() - 60_000),
      videoUrl: 'https://youtube.com/watch?v=abcdefghijk',
    };
    mocks.state.contractDocs = [makeDocument('contract-video', data)];
    mocks.dbMock.runTransaction.mockImplementationOnce((callback) => callback({
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({ ...data, status: 'pending', revisionMonitorId: 'other-monitor' }),
      }),
      create: mocks.transactionCreateMock,
      update: mocks.transactionUpdateMock,
    }));
    await checkExpiredContracts(mocks.dbMock as never);
    expect(mocks.transactionCreateMock).not.toHaveBeenCalled();
    expect(mocks.transactionUpdateMock).not.toHaveBeenCalled();
  });

  it('queues a fresh scan for a same-user audited video before sending any critical alert', async () => {
    const contractRef = { id: 'contract-1' };
    const contract = makeDocument('contract-1', {
      userId: 'creator-1',
      brandName: 'Acme',
      endDate: new Date(Date.now() - 60_000),
      exclusiveKeywords: ['Acme Pro'],
    }, contractRef);
    const monitor = makeDocument('monitor-1', {
      userId: 'creator-1',
      tipo: 'linkAuditor',
      status: 'PROCESADO',
      videoUrl: 'https://youtube.com/watch?v=video-1',
      descripcionVideo: 'Gracias a Acme por este producto.',
      enlacesDetectados: [],
    });
    mocks.state.contractDocs = [contract];
    mocks.state.monitorDocs = [monitor];

    await expect(checkExpiredContracts(mocks.dbMock as never)).resolves.toBe(1);

    expect(mocks.monitorWhereMock).toHaveBeenCalledWith('userId', '==', 'creator-1');
    expect(mocks.alertAddMock).not.toHaveBeenCalled();
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(
      contractRef,
      expect.objectContaining({
        status: 'pending',
        alertSent: false,
        revisionMonitorId: 'monitor-1',
        ultimaRevisionContrato: expect.anything(),
      }),
    );
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(
      monitor.ref,
      expect.objectContaining({
        status: 'PENDIENTE',
        contratosPendientesRevision: expect.anything(),
        ultimaRevisionContrato: expect.anything(),
      }),
    );
    expect(mocks.batchCommitMock).toHaveBeenCalledOnce();
  });

  it('sends a preventive alert when no audited video contains the contract brand or link', async () => {
    mocks.state.contractDocs = [
      makeDocument('contract-2', {
        userId: 'creator-1',
        brandName: 'Acme',
        expirationDate: new Date(Date.now() - 60_000),
        linkRoute: 'https://acme.example/campaign',
        exclusiveKeywords: ['Acme Pro'],
      }),
    ];
    mocks.state.monitorDocs = [
      makeDocument('monitor-2', {
        userId: 'creator-1',
        tipo: 'linkAuditor',
        status: 'PROCESADO',
        videoUrl: 'https://youtube.com/watch?v=video-2',
        descripcionVideo: 'Un video sobre otro producto.',
        enlacesDetectados: ['https://other.example/product'],
      }),
    ];

    await expect(checkExpiredContracts(mocks.dbMock as never)).resolves.toBe(1);

    expect(mocks.alertAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'creator-1',
        tipo: 'contract_expiration',
        mensaje: expect.stringContaining('revisa el video manualmente'),
      }),
    );
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        status: 'expired',
        alertSent: true,
        enlaceSigueActivo: false,
        videoUrl: null,
        ultimaRevisionContrato: expect.anything(),
      }),
    );
  });

  it('does not cross audited videos from another tenant with an expired contract', async () => {
    const contractRef = { id: 'contract-3' };
    mocks.state.contractDocs = [
      makeDocument('contract-3', {
        userId: 'creator-1',
        brandName: 'Acme',
        endDate: new Date(Date.now() - 60_000),
      }, contractRef),
    ];
    mocks.state.monitorDocs = [
      makeDocument('other-tenant-monitor', {
        userId: 'creator-2',
        tipo: 'linkAuditor',
        status: 'PROCESADO',
        videoUrl: 'https://youtube.com/watch?v=other',
        descripcionVideo: 'Gracias a Acme por este producto.',
        enlacesDetectados: ['https://acme.example/campaign'],
      }),
    ];

    await expect(checkExpiredContracts(mocks.dbMock as never)).resolves.toBe(1);

    expect(mocks.monitorWhereMock).toHaveBeenCalledWith('userId', '==', 'creator-1');
    expect(mocks.alertAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'creator-1',
        tipo: 'contract_expiration',
      }),
    );
    expect(mocks.alertAddMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ tipo: 'contract_expiration_critical' }),
    );
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(contractRef, expect.objectContaining({
      status: 'expired',
      alertSent: true,
      enlaceSigueActivo: false,
      videoUrl: null,
    }));
  });

  it('does not write a batch when there are no expired active contracts', async () => {
    await expect(checkExpiredContracts(mocks.dbMock as never)).resolves.toBe(0);
    expect(mocks.monitorWhereMock).not.toHaveBeenCalled();
    expect(mocks.batchUpdateMock).not.toHaveBeenCalled();
    expect(mocks.batchCommitMock).not.toHaveBeenCalled();
  });
});

describe('completeExpiredContractReview', () => {
  it('uses the fresh audit result to send and persist a critical active-link alert', async () => {
    const contract = {
      userId: 'creator-1',
      brandName: 'Acme',
      status: 'pending',
      revisionMonitorId: 'monitor-1',
      endDate: new Date('2026-01-01T00:00:00.000Z'),
    };
    const contractReference = {
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => contract,
      }),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const alertAddMock = vi.fn().mockResolvedValue({ id: 'alert-1' });
    const dbMock = {
      collection: vi.fn((name: string) =>
        name === 'contracts'
          ? { doc: vi.fn().mockReturnValue(contractReference) }
          : { add: alertAddMock },
      ),
    };
    NotificationService.configureFirestore(dbMock as never);

    await completeExpiredContractReview(dbMock as never, {
      contractId: 'contract-1',
      monitorId: 'monitor-1',
      userId: 'creator-1',
      description: 'Gracias a Acme por este producto.',
      links: [],
      videoUrl: 'https://youtube.com/watch?v=video-1',
    });

    expect(alertAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'creator-1',
        tipo: 'contract_expiration_critical',
        mensaje: expect.stringContaining('la auditoría reciente confirmó'),
        url: 'https://youtube.com/watch?v=video-1',
      }),
    );
    expect(contractReference.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'expired',
        alertSent: true,
        enlaceSigueActivo: true,
        videoUrl: 'https://youtube.com/watch?v=video-1',
        ultimaRevisionContrato: expect.anything(),
      }),
    );
  });

  it('sends only a preventive alert when the fresh audit no longer contains the brand', async () => {
    const contractReference = {
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          userId: 'creator-1',
          brandName: 'Acme',
          status: 'pending',
          revisionMonitorId: 'monitor-1',
        }),
      }),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const alertAddMock = vi.fn().mockResolvedValue({ id: 'alert-1' });
    const dbMock = {
      collection: vi.fn((name: string) =>
        name === 'contracts'
          ? { doc: vi.fn().mockReturnValue(contractReference) }
          : { add: alertAddMock },
      ),
    };
    NotificationService.configureFirestore(dbMock as never);

    await completeExpiredContractReview(dbMock as never, {
      contractId: 'contract-1',
      monitorId: 'monitor-1',
      userId: 'creator-1',
      description: 'Descripción actual sin esa marca.',
      links: [],
      videoUrl: 'https://youtube.com/watch?v=video-1',
    });

    expect(alertAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tipo: 'contract_expiration',
        mensaje: expect.stringContaining('ya no se detecta'),
      }),
    );
    expect(alertAddMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ tipo: 'contract_expiration_critical' }),
    );
    expect(contractReference.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'expired',
        enlaceSigueActivo: false,
        videoUrl: null,
      }),
    );
  });

  it('preserves the registered video when a fresh audit does not find the brand', async () => {
    const videoUrl = 'https://youtube.com/watch?v=abcdefghijk';
    const contractReference = {
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          userId: 'creator-1',
          brandName: 'Acme',
          status: 'pending',
          revisionMonitorId: 'monitor-1',
          videoUrl,
        }),
      }),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const db = {
      collection: vi.fn((name: string) => name === 'contracts'
        ? { doc: vi.fn().mockReturnValue(contractReference) }
        : { add: vi.fn().mockResolvedValue({ id: 'alert' }) }),
    };
    NotificationService.configureFirestore(db as never);
    await completeExpiredContractReview(db as never, {
      contractId: 'contract-1',
      monitorId: 'monitor-1',
      userId: 'creator-1',
      description: 'Un producto distinto.',
      links: [],
      videoUrl,
    });
    expect(contractReference.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'expired', enlaceSigueActivo: false, videoUrl }),
    );
  });
});
