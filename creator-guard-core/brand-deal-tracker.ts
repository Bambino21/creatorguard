import {
  FieldValue,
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
  const contractValues = getContractMatchValues(contract.data());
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

function getContractMatchValues(contract: Record<string, unknown>): string[] {
  return [
    contract['brandName'],
    ...getStringValues(contract['exclusiveKeywords']),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

function doesFreshContentMatch(
  contract: Record<string, unknown>,
  description: string,
  links: string[],
): boolean {
  const searchableText = `${description}\n${links.join('\n')}`.toLowerCase();
  if (
    getContractMatchValues(contract).some((value) =>
      searchableText.includes(value.toLowerCase().trim()),
    )
  ) {
    return true;
  }

  const routes = [contract['linkRoute'], contract['linkOrNote']].filter(
    (value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value),
  );
  return routes.some((route) =>
    links.some((link) => link.toLowerCase().includes(route.toLowerCase())),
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

async function getUserMonitorDocuments(
  db: Firestore,
  userId: string,
): Promise<QueryDocumentSnapshot[]> {
  const snapshot = await db
    .collection('monitores')
    .where('userId', '==', userId)
    .get();
  return snapshot.docs;
}

export async function checkExpiredContracts(db: Firestore): Promise<number> {
  NotificationService.configureFirestore(db);
  const now = new Date();
  const activeContracts = await db
    .collection('contracts')
    .where('status', 'in', ['active', 'pending'])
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

  const monitorCache = new Map<string, QueryDocumentSnapshot[]>();
  for (const userId of new Set(expiredContracts.map(({ userId }) => userId))) {
    monitorCache.set(userId, await getUserMonitorDocuments(db, userId));
  }

  for (let offset = 0; offset < expiredContracts.length; offset += MAX_CONTRACTS_PER_BATCH) {
    const contractsInBatch = expiredContracts.slice(offset, offset + MAX_CONTRACTS_PER_BATCH);
    const reviewQueue = new Map<
      string,
      {
        monitor: QueryDocumentSnapshot;
        contractIds: string[];
      }
    >();
    const batch = db.batch();
    let hasBatchWrites = false;

    for (const { contract, endDate, userId, brandName } of contractsInBatch) {
      const contractData = contract.data();
      const existingMonitorId = contractData['revisionMonitorId'];
      const userMonitors = monitorCache.get(userId) ?? [];
      const retryMonitor =
        typeof existingMonitorId === 'string'
          ? userMonitors.find((monitor) => monitor.id === existingMonitorId)
          : undefined;
      const matchingMonitor =
        retryMonitor ??
        userMonitors.find((document) => {
          const monitor = toAuditedMonitor(document, userId);
          return monitor !== null && getMonitorMatches(contract, monitor);
        });

      if (matchingMonitor) {
        const currentStatus = String(matchingMonitor.get('status')).toUpperCase();
        if (
          contractData['status'] === 'pending' &&
          (currentStatus === 'PENDIENTE' || currentStatus === 'PROCESANDO')
        ) {
          continue;
        }

        const queueEntry = reviewQueue.get(matchingMonitor.id) ?? {
          monitor: matchingMonitor,
          contractIds: [],
        };
        queueEntry.contractIds.push(contract.id);
        reviewQueue.set(matchingMonitor.id, queueEntry);
        batch.update(contract.ref, {
          status: 'pending',
          alertSent: false,
          revisionMonitorId: matchingMonitor.id,
          ultimaRevisionContrato: Timestamp.fromDate(now),
        });
        hasBatchWrites = true;
        continue;
      }

      if (contractData['status'] === 'pending') {
        continue;
      }

      await NotificationService.sendAlert(
        userId,
        'Contrato de marca vencido',
        `El contrato con ${brandName} (${contract.id}) venció el ${endDate.toISOString()}. No se encontró una auditoría reciente que permita verificar automáticamente si la mención o el enlace sigue publicado; revisa el video manualmente.`,
        { tipo: 'contract_expiration' },
      );
      batch.update(contract.ref, {
        status: 'expired',
        alertSent: true,
        enlaceSigueActivo: false,
        videoUrl: null,
        ultimaRevisionContrato: Timestamp.fromDate(now),
      });
      hasBatchWrites = true;
    }

    for (const { monitor, contractIds } of reviewQueue.values()) {
      batch.update(monitor.ref, {
        status: 'PENDIENTE',
        contratosPendientesRevision: FieldValue.arrayUnion(...contractIds),
        ultimaRevisionContrato: Timestamp.fromDate(now),
        fechaActualizacion: Timestamp.fromDate(now),
      });
      hasBatchWrites = true;
    }

    if (hasBatchWrites) {
      await batch.commit();
    }
  }

  return expiredContracts.length;
}

export async function completeExpiredContractReview(
  db: Firestore,
  input: {
    contractId: string;
    monitorId: string;
    userId: string;
    description: string;
    links: string[];
    videoUrl: string;
  },
): Promise<void> {
  const contractReference = db.collection('contracts').doc(input.contractId);
  const contractSnapshot = await contractReference.get();
  const contract = contractSnapshot.data();
  if (
    !contractSnapshot.exists ||
    !contract ||
    contract['userId'] !== input.userId ||
    contract['status'] !== 'pending' ||
    contract['revisionMonitorId'] !== input.monitorId
  ) {
    return;
  }

  const linkIsActive = doesFreshContentMatch(contract, input.description, input.links);
  const endDate = getDate(contract['expirationDate']) ?? getDate(contract['endDate']);
  const brandName =
    typeof contract['brandName'] === 'string' ? contract['brandName'] : 'la marca';
  await NotificationService.sendAlert(
    input.userId,
    linkIsActive ? 'Contrato vencido: enlace activo detectado' : 'Contrato de marca vencido',
    linkIsActive
      ? `Contrato vencido — el contrato con ${brandName} venció el ${endDate?.toISOString() ?? 'una fecha anterior'}, y la auditoría reciente confirmó que el enlace o mención sigue publicado en el video ${input.videoUrl}. Estás regalando publicidad.`
      : `El contrato con ${brandName} venció el ${endDate?.toISOString() ?? 'una fecha anterior'}. La auditoría reciente confirmó que ya no se detecta la mención ni el enlace en ${input.videoUrl}.`,
    {
      tipo: linkIsActive ? 'contract_expiration_critical' : 'contract_expiration',
      ...(linkIsActive ? { url: input.videoUrl } : {}),
    },
  );
  await contractReference.update({
    status: 'expired',
    alertSent: true,
    enlaceSigueActivo: linkIsActive,
    videoUrl: linkIsActive ? input.videoUrl : null,
    ultimaRevisionContrato: Timestamp.now(),
  });
}
