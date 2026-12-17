import {
  FieldValue,
  Timestamp,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { NotificationService } from './services/notification-service';
import type { AuditedLink } from './link-checker';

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
  videoUrl?: string;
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
export const CONTRACT_REVIEW_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const CONTRACT_REVIEW_LEASE_MS = 15 * 60_000;

export async function queueContractReview(
  db: Firestore,
  contractId: string,
  userId: string,
  force = false,
): Promise<{ monitorId: string; queued: boolean } | null> {
  const contractRef = db.collection('contracts').doc(contractId);
  const newMonitorRef = db.collection('monitores').doc();
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(contractRef);
    const data = snapshot.data();
    if (!snapshot.exists || !data || data['userId'] !== userId ||
        !['active', 'pending', 'expired'].includes(data['status'])) return null;
    const videoUrl = typeof data['videoUrl'] === 'string' ? data['videoUrl'].trim() : '';
    const endDate = getDate(data['expirationDate']) ?? getDate(data['endDate']);
    if (!videoUrl || !endDate) return null;
    const now = Date.now();
    const lastReview = getDate(data['ultimaRevisionContrato']);
    const expiredSinceReview = endDate.getTime() <= now &&
      (!lastReview || lastReview.getTime() < endDate.getTime());
    const oldMonitorId = data['revisionMonitorId'];
    let stalled = false;
    if (typeof oldMonitorId === 'string') {
      const old = await transaction.get(db.collection('monitores').doc(oldMonitorId));
      const oldData = old.data();
      if (old.exists && oldData?.['userId'] === userId && oldData['status'] === 'PENDIENTE') {
        return { monitorId: oldMonitorId, queued: force };
      }
      if (old.exists && oldData?.['userId'] === userId && oldData['status'] === 'PROCESANDO') {
        const updatedAt = getDate(oldData['fechaActualizacion']) ?? lastReview;
        if (updatedAt && now - updatedAt.getTime() < CONTRACT_REVIEW_LEASE_MS) {
          return { monitorId: oldMonitorId, queued: false };
        }
        stalled = true;
      }
    }
    if (!force && !stalled && lastReview && !expiredSinceReview &&
        now - lastReview.getTime() < CONTRACT_REVIEW_INTERVAL_MS) return null;
    transaction.create(newMonitorRef, {
      userId, url: videoUrl, tipo: 'linkAuditor', status: 'PENDIENTE',
      recheckEnabled: false, contratosPendientesRevision: [contractId],
      fechaActualizacion: Timestamp.now(),
    });
    transaction.update(contractRef, {
      revisionMonitorId: newMonitorRef.id,
      ultimaRevisionContrato: Timestamp.now(),
    });
    return { monitorId: newMonitorRef.id, queued: true };
  });
}

export async function checkDueContracts(db: Firestore): Promise<number> {
  const snapshot = await db.collection('contracts')
    .where('status', 'in', ['active', 'pending', 'expired']).get();
  let queued = 0;
  for (const contract of snapshot.docs) {
    const userId = contract.get('userId');
    if (typeof userId !== 'string' || !userId.trim()) {
      console.error(`El contrato ${contract.id} no tiene usuario válido.`);
      continue;
    }
    try {
      if (!contract.get('videoUrl')) {
        const alertRef = db.collection('alertas').doc();
        await db.runTransaction(async (transaction) => {
          const current = await transaction.get(contract.ref);
          const data = current.data();
          const endDate = data && (getDate(data['expirationDate']) ?? getDate(data['endDate']));
          if (!current.exists || !data || data['userId'] !== userId ||
              !['active', 'pending'].includes(data['status']) ||
              data['videoUrl'] || data['alertSent'] || !endDate || endDate.getTime() > Date.now()) return;
          transaction.update(contract.ref, { status: 'expired', alertSent: true });
          transaction.create(alertRef, {
            userId, tipo: 'contract_expiration',
            mensaje: `El contrato con ${data['brandName'] || 'la marca'} venció, pero no tiene video registrado para revisarlo automáticamente.`,
            url: '', leida: false, createdAt: Timestamp.now(),
          });
        });
        continue;
      }
      const result = await queueContractReview(db, contract.id, userId);
      if (result?.queued) queued++;
    } catch (error: unknown) {
      console.error(`No se pudo programar la revisión del contrato ${contract.id}:`, error);
    }
  }
  return queued;
}

export async function completeContractReview(
  db: Firestore,
  input: {
    contractId: string; monitorId: string; userId: string; videoUrl: string;
    description: string; auditedLinks: AuditedLink[];
  },
): Promise<void> {
  if (!input.description.trim()) throw new Error('La descripción del video no está disponible.');
  const contractRef = db.collection('contracts').doc(input.contractId);
  const alertRef = db.collection('alertas').doc();
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(contractRef);
    const contract = snapshot.data();
    if (!snapshot.exists || !contract || contract['userId'] !== input.userId ||
        !['active', 'pending', 'expired'].includes(contract['status']) ||
        contract['revisionMonitorId'] !== input.monitorId ||
        (contract['videoUrl'] && contract['videoUrl'] !== input.videoUrl)) return;
    const endDate = getDate(contract['expirationDate']) ?? getDate(contract['endDate']);
    if (!endDate) throw new Error(`El contrato ${input.contractId} no tiene fecha válida.`);
    const links = input.auditedLinks.map((link) => link.url);
    const found = doesFreshContentMatch(contract, input.description, links);
    const values = getContractMatchValues(contract).map((value) => value.trim().toLowerCase());
    const routes = [contract['linkRoute'], contract['linkOrNote']]
      .filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value))
      .map((value) => value.toLowerCase());
    const broken = input.auditedLinks.some((link) =>
      link.status !== 'ok' && [...values, ...routes].some((value) => link.url.toLowerCase().includes(value)));
    const expired = endDate.getTime() <= Date.now();
    const brand = typeof contract['brandName'] === 'string' ? contract['brandName'] : 'la marca';
    const message = expired
      ? found
        ? `Contrato vencido con ${brand}: la marca o su enlace sigue en tu video.`
        : `Contrato vencido con ${brand}: no detectamos el nombre de la marca por texto. Verifica si el enlace sigue activo.`
      : !found ? `Contrato vigente con ${brand}: no se detectó la marca ni su enlace en el video.`
        : broken ? `Contrato vigente con ${brand}: se detectó un enlace de la marca roto o agotado.` : '';
    transaction.update(contractRef, {
      status: expired ? 'expired' : 'active',
      enlaceSigueActivo: found,
      brandTextDetected: found,
      brandVerificationNote: expired && !found
        ? 'No detectamos el nombre de la marca por texto · Verifica si el enlace sigue activo.'
        : '',
      videoUrl: input.videoUrl,
      ultimaRevisionContrato: Timestamp.now(),
      alertSent: Boolean(message),
    });
    if (message) transaction.create(alertRef, {
      userId: input.userId, tipo: expired ? 'contract_expiration_critical' : 'contract_active_risk',
      mensaje: message, url: input.videoUrl, leida: false, createdAt: Timestamp.now(),
    });
  });
}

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
      const registeredVideoUrl =
        typeof contractData['videoUrl'] === 'string' ? contractData['videoUrl'].trim() : '';
      const retryMonitor =
        typeof existingMonitorId === 'string'
          ? userMonitors.find((monitor) =>
              monitor.id === existingMonitorId &&
              monitor.get('userId') === userId &&
              monitor.get('tipo') === 'linkAuditor' &&
              (!registeredVideoUrl ||
                (monitor.get('url') ?? monitor.get('videoUrl')) === registeredVideoUrl),
            )
          : undefined;

      if (registeredVideoUrl && !retryMonitor) {
        const monitorRef = db.collection('monitores').doc();
        await db.runTransaction(async (transaction) => {
          const current = await transaction.get(contract.ref);
          const data = current.data();
          if (
            !current.exists ||
            !data ||
            data['userId'] !== userId ||
            !['active', 'pending'].includes(data['status']) ||
            data['videoUrl'] !== registeredVideoUrl ||
            data['revisionMonitorId'] !== existingMonitorId
          ) {
            return;
          }
          const currentEndDate = getDate(data['expirationDate']) ?? getDate(data['endDate']);
          if (!currentEndDate || currentEndDate.getTime() > now.getTime()) return;
          if (typeof existingMonitorId === 'string') {
            const existing = await transaction.get(db.collection('monitores').doc(existingMonitorId));
            const existingData = existing.data();
            if (
              existing.exists &&
              existingData?.['userId'] === userId &&
              existingData['tipo'] === 'linkAuditor' &&
              (existingData['url'] ?? existingData['videoUrl']) === registeredVideoUrl
            ) {
              return;
            }
          }
          transaction.create(monitorRef, {
            userId,
            url: registeredVideoUrl,
            tipo: 'linkAuditor',
            status: 'PENDIENTE',
            recheckEnabled: false,
            contratosPendientesRevision: [contract.id],
            fechaActualizacion: Timestamp.fromDate(now),
          });
          transaction.update(contract.ref, {
            status: 'pending',
            alertSent: false,
            revisionMonitorId: monitorRef.id,
            ultimaRevisionContrato: Timestamp.fromDate(now),
          });
        });
        continue;
      }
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
    contract['revisionMonitorId'] !== input.monitorId ||
    (typeof contract['videoUrl'] === 'string' &&
      contract['videoUrl'].trim() !== input.videoUrl)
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
      : `El contrato con ${brandName} venció el ${endDate?.toISOString() ?? 'una fecha anterior'}. No detectamos el nombre de la marca por texto · Verifica si el enlace sigue activo en ${input.videoUrl}.`,
    {
      tipo: linkIsActive ? 'contract_expiration_critical' : 'contract_expiration',
      ...(linkIsActive ? { url: input.videoUrl } : {}),
    },
  );
  await contractReference.update({
    status: 'expired',
    alertSent: true,
    enlaceSigueActivo: linkIsActive,
    brandTextDetected: linkIsActive,
    brandVerificationNote: linkIsActive
      ? ''
      : 'No detectamos el nombre de la marca por texto · Verifica si el enlace sigue activo.',
    videoUrl: typeof contract['videoUrl'] === 'string'
      ? contract['videoUrl']
      : linkIsActive ? input.videoUrl : null,
    ultimaRevisionContrato: Timestamp.now(),
  });
}
