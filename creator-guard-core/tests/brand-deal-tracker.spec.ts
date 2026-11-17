import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkExpiredContracts } from '../brand-deal-tracker';
import { NotificationService } from '../services/notification-service';

const { batchCommitMock, batchUpdateMock, alertAddMock, queryWhereMock, queryGetMock, dbMock } =
  vi.hoisted(() => {
    const batchCommitMock = vi.fn();
    const batchUpdateMock = vi.fn();
    const alertAddMock = vi.fn();
    const queryWhereMock = vi.fn();
    const queryGetMock = vi.fn();
    const query = {
      where: queryWhereMock,
      get: queryGetMock,
    };
    queryWhereMock.mockReturnValue(query);

    return {
      batchCommitMock,
      batchUpdateMock,
      alertAddMock,
      queryWhereMock,
      queryGetMock,
      dbMock: {
        collection: vi.fn((name: string) =>
          name === 'contracts' ? query : { add: alertAddMock },
        ),
        batch: vi.fn(() => ({ update: batchUpdateMock, commit: batchCommitMock })),
      },
    };
  });

describe('checkExpiredContracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryWhereMock.mockReturnThis();
    queryGetMock.mockResolvedValue({ docs: [] });
    batchCommitMock.mockResolvedValue(undefined);
    alertAddMock.mockResolvedValue({ id: 'alert-1' });
    NotificationService.configureFirestore(dbMock as never);
  });

  it('notifies the contract owner and marks expired contracts', async () => {
    const contractRef = { id: 'contract-1' };
    const endDate = new Date(Date.now() - 60_000);
    queryGetMock.mockResolvedValue({
      docs: [
        {
          id: 'contract-1',
          ref: contractRef,
          get: (field: string) =>
            ({
              userId: 'creator-1',
              brandName: 'Acme',
              endDate,
            })[field],
        },
      ],
    });

    await expect(checkExpiredContracts(dbMock as never)).resolves.toBe(1);

    expect(queryWhereMock).toHaveBeenNthCalledWith(1, 'status', '==', 'active');
    expect(queryWhereMock).toHaveBeenNthCalledWith(2, 'endDate', '<=', expect.any(Date));
    expect(alertAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'creator-1',
        tipo: 'contract_expiration',
        mensaje: expect.stringContaining('Acme'),
        leida: false,
        createdAt: expect.anything(),
      }),
    );
    expect(batchUpdateMock).toHaveBeenCalledWith(contractRef, {
      status: 'expired',
      alertSent: true,
    });
    expect(batchCommitMock).toHaveBeenCalledOnce();
  });

  it('does not write a batch when there are no expired active contracts', async () => {
    await expect(checkExpiredContracts(dbMock as never)).resolves.toBe(0);
    expect(batchUpdateMock).not.toHaveBeenCalled();
    expect(batchCommitMock).not.toHaveBeenCalled();
  });
});
