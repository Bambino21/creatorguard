import {
  Timestamp,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { NotificationService } from './services/notification-service';

export interface BrandContract {
  id?: string;
  userId: string;
  brandName: string;
  campaignName: string;
  startDate: Date | string;
  endDate: Date | string;
  status: 'active' | 'expired' | 'pending';
  exclusiveKeywords: string[];
  alertSent: boolean;
}

const MAX_CONTRACTS_PER_BATCH = 250;

function getDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (value instanceof Timestamp) {
    return value.toDate();
  }
  if (typeof value === 'string') {
    const parsedDate = new Date(value);
    return Number.isNaN(parsedDate.getTime()) ? null : parsedDate;
  }
  return null;
}

export async function checkExpiredContracts(db: Firestore): Promise<number> {
  const now = new Date();
  const activeContracts = await db
    .collection('contracts')
    .where('status', '==', 'active')
    .where('endDate', '<=', now)
    .get();
  const expiredContracts: Array<{ contract: QueryDocumentSnapshot; endDate: Date }> = [];
  for (const contract of activeContracts.docs) {
    const endDate = getDate(contract.get('endDate'));
    if (!endDate) {
      console.warn(`El contrato ${contract.id} tiene una fecha de expiración inválida.`);
    } else if (endDate.getTime() <= now.getTime()) {
      expiredContracts.push({ contract, endDate });
    }
  }

  for (let offset = 0; offset < expiredContracts.length; offset += MAX_CONTRACTS_PER_BATCH) {
    const batch = db.batch();
    const contractsInBatch = expiredContracts.slice(offset, offset + MAX_CONTRACTS_PER_BATCH);
    const notifications: Array<{
      contractId: string;
      userId: string;
      brandName: string;
      endDate: Date;
    }> = [];

    for (const { contract, endDate } of contractsInBatch) {
      const brandName = contract.get('brandName');
      const userId = contract.get('userId');
      if (typeof brandName !== 'string' || typeof userId !== 'string') {
        throw new Error(`El contrato ${contract.id} no tiene brandName o userId válido.`);
      }

      batch.update(contract.ref, { status: 'expired', alertSent: true });
      batch.create(db.collection('alerts').doc(`${contract.id}_contract_expiration`), {
        userId,
        type: 'contract_expiration',
        message: `El contrato con ${brandName} ha expirado el ${endDate.toISOString()}.`,
        createdAt: new Date(),
      });
      notifications.push({ contractId: contract.id, userId, brandName, endDate });
    }

    await batch.commit();

    await Promise.all(
      notifications.map(({ contractId, userId, brandName, endDate }) =>
        NotificationService.sendAlert(
          userId,
          'Contrato de marca vencido',
          `El contrato con ${brandName} (${contractId}) ha expirado el ${endDate.toISOString()}.`,
        ),
      ),
    );
  }

  return expiredContracts.length;
}
