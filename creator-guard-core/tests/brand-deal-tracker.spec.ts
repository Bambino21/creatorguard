import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkExpiredContracts } from '../brand-deal-tracker';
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
  const batchCommitMock = vi.fn();
  const contractQuery = { where: contractWhereMock, get: contractGetMock };
  const batch = { update: batchUpdateMock, commit: batchCommitMock };
  const dbMock = {
    collection: vi.fn((name: string) => {
      if (name === 'contracts') {
        return contractQuery;
      }
      if (name === 'monitores') {
        return { where: monitorWhereMock };
      }
      return { add: alertAddMock };
    }),
    batch: vi.fn(() => batch),
  };
  return {
    state,
    contractWhereMock,
    contractGetMock,
    monitorWhereMock,
    alertAddMock,
    batchUpdateMock,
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
    mocks.alertAddMock.mockResolvedValue({ id: 'alert-1' });
    NotificationService.configureFirestore(mocks.dbMock as never);
  });

  it('sends a critical alert when a same-user audited video still mentions the brand', async () => {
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
    expect(mocks.alertAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'creator-1',
        tipo: 'contract_expiration_critical',
        mensaje: expect.stringContaining('Estás regalando publicidad.'),
        url: 'https://youtube.com/watch?v=video-1',
      }),
    );
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(contractRef, {
      status: 'expired',
      alertSent: true,
      enlaceSigueActivo: true,
      videoUrl: 'https://youtube.com/watch?v=video-1',
    });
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
        mensaje: expect.stringContaining('Revisa manualmente'),
      }),
    );
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ enlaceSigueActivo: false, videoUrl: null }),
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
    expect(mocks.batchUpdateMock).toHaveBeenCalledWith(contractRef, {
      status: 'expired',
      alertSent: true,
      enlaceSigueActivo: false,
      videoUrl: null,
    });
  });

  it('does not write a batch when there are no expired active contracts', async () => {
    await expect(checkExpiredContracts(mocks.dbMock as never)).resolves.toBe(0);
    expect(mocks.monitorWhereMock).not.toHaveBeenCalled();
    expect(mocks.batchUpdateMock).not.toHaveBeenCalled();
    expect(mocks.batchCommitMock).not.toHaveBeenCalled();
  });
});
