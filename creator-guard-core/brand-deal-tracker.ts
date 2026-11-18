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
  status: 'active' | 'expired' | 'pending' | 'completed';
  exclusiveKeywords: string[];
  alertSent: boolean;
  amount?: number;
  linkOrNote?: string;
  linkRoute?: string;
}

interface AuditedMonitor {
  userId: string;
  videoUrl: string;
  searchableContent: string;
  extractedLinks: string[];
}

interface ExpiredContract {
  contract: QueryDocumentSnapshot;
  endDate: Date;
  userId: string;
  brandName: string;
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

function getStringValues(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (typeof entry === 'string') {
      return [entry];
    }
    if (entry !== null && typeof entry === 'object' && 'url' in entry) {
      const url = entry.url;
      return typeof url === 'string' ? [url] : [];
    }
    return [];
  });
}

function getMonitorMatches(contract: QueryDocumentSnapshot, monitor: AuditedMonitor): boolean {
  const contractValues = [
    contract.get('brandName'),
    ...getStringValues(contract.get('exclusiveKeywords')),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const searchableText = `${monitor.searchableContent}\n${monitor.extractedLinks.join('\n')}`.toLowerCase();
  if (contractValues.some((value) => searchableText.includes(value.toLowerCase().trim()))) {
    return true;
  }

  const routeValues = [
    contract.get('linkRoute'),
    contract.get('linkOrNote'),
  ].filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value));
  return routeValues.some((route) =>
    monitor.extractedLinks.some((link) => link.toLowerCase().includes(route.toLowerCase())),
  );
}

function toAuditedMonitor(document: QueryDocumentSnapshot, userId: string): AuditedMonitor | null {
  const data = document.data();
  if (
    data['userId'] !== userId ||
    data['tipo'] !== 'linkAuditor' ||
    String(data['status']).toUpperCase() !== 'PROCESADO'
  ) {
    return null;
  }

  const videoUrl = data['videoUrl'] ?? data['url'];
  if (typeof videoUrl !== 'string' || !videoUrl.trim()) {
    return null;
  }

  const extractedLinks = [
    ...getStringValues(data['enlacesDetectados']),
    ...getStringValues(data['links']),
  ];
  return {
    userId,
    videoUrl,
    searchableContent:
      typeof data['descripcionVideo'] === 'string'
        ? data['descripcionVideo']
        : typeof data['description'] === 'string'
          ? data['description']
          : '',
    extractedLinks,
  };
}

async function getUserMonitors(db: Firestore, userId: string): Promise<AuditedMonitor[]> {
  const snapshot = await db
    .collection('monitores')
    .where('userId', '==', userId)
    .get();
  return snapshot.docs.flatMap((document) => {
    const monitor = toAuditedMonitor(document, userId);
    return monitor ? [monitor] : [];
  });
}

export async function checkExpiredContracts(db: Firestore): Promise<number> {
  NotificationService.configureFirestore(db);
  const now = new Date();
  const activeContracts = await db
    .collection('contracts')
    .where('status', '==', 'active')
    .get();
  const expiredContracts: ExpiredContract[] = [];

  for (const contract of activeContracts.docs) {
    const endDate = getDate(contract.get('expirationDate')) ?? getDate(contract.get('endDate'));
    if (!endDate) {
      console.warn(`El contrato ${contract.id} tiene una fecha de expiración inválida.`);
      continue;
    }
    if (endDate.getTime() > now.getTime()) {
      continue;
    }

    const brandName = contract.get('brandName');
    const userId = contract.get('userId');
    if (typeof brandName !== 'string' || typeof userId !== 'string' || !userId.trim()) {
      throw new Error(`El contrato ${contract.id} no tiene brandName o userId válido.`);
    }
    expiredContracts.push({ contract, endDate, userId, brandName });
  }

  const monitorCache = new Map<string, AuditedMonitor[]>();
  for (const userId of new Set(expiredContracts.map(({ userId }) => userId))) {
    monitorCache.set(userId, await getUserMonitors(db, userId));
  }

  const contractUpdates: Array<{
    ref: QueryDocumentSnapshot['ref'];
    data: {
      status: 'expired';
      alertSent: true;
      enlaceSigueActivo: boolean;
      videoUrl: string | null;
    };
  }> = [];
  for (let offset = 0; offset < expiredContracts.length; offset += MAX_CONTRACTS_PER_BATCH) {
    const contractsInBatch = expiredContracts.slice(offset, offset + MAX_CONTRACTS_PER_BATCH);
    const updates = await Promise.all(
      contractsInBatch.map(async ({ contract, endDate, userId, brandName }) => {
        const matchingMonitor = (monitorCache.get(userId) ?? []).find((monitor) =>
          getMonitorMatches(contract, monitor),
        );
        const videoUrl = matchingMonitor?.videoUrl ?? null;
        const linkIsActive = matchingMonitor !== undefined;
        const alertType = linkIsActive
          ? 'contract_expiration_critical'
          : 'contract_expiration';
        const message = linkIsActive
          ? `Contrato vencido — el contrato con ${brandName} venció el ${endDate.toISOString()}, pero el enlace o mención sigue publicado en el video ${videoUrl}. Estás regalando publicidad.`
          : `El contrato con ${brandName} (${contract.id}) venció el ${endDate.toISOString()}. Revisa manualmente que ya no quede publicidad activa.`;

        await NotificationService.sendAlert(
          userId,
          linkIsActive ? 'Contrato vencido: enlace activo detectado' : 'Contrato de marca vencido',
          message,
          {
            tipo: alertType,
            ...(videoUrl ? { url: videoUrl } : {}),
          },
        );

        return {
          ref: contract.ref,
          data: {
            status: 'expired',
            alertSent: true,
            enlaceSigueActivo: linkIsActive,
            videoUrl,
          },
        };
      }),
    );

    const batch = db.batch();
    for (const update of updates) {
      batch.update(update.ref, update.data);
    }
    await batch.commit();
  }

  return expiredContracts.length;
}
