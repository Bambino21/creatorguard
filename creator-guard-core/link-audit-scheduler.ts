import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';

function getTimestamp(value: unknown): number | null {
  const date = value instanceof Timestamp ? value.toDate() : value instanceof Date ? value : null;
  return date && Number.isFinite(date.getTime()) ? date.getTime() : null;
}

export function isLinkAuditDue(
  data: DocumentData,
  now: Date,
  intervalMs: number,
): boolean {
  if (
    data['tipo'] !== 'linkAuditor' ||
    !['PROCESADO', 'ERROR'].includes(String(data['status']).toUpperCase()) ||
    data['recheckEnabled'] === false ||
    data['activo'] === false
  ) {
    return false;
  }

  const lastReview =
    (String(data['status']).toUpperCase() === 'ERROR'
      ? getTimestamp(data['fechaActualizacion'])
      : null) ??
    getTimestamp(data['ultimaAuditoria']) ??
    getTimestamp(data['updatedAt']) ??
    getTimestamp(data['fechaActualizacion']) ??
    getTimestamp(data['ultimaVerificacion']);
  return lastReview === null || now.getTime() - lastReview >= intervalMs;
}

export async function enqueueDueLinkAudits(
  db: Firestore,
  intervalMs: number,
  now = new Date(),
): Promise<number> {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || !Number.isFinite(now.getTime())) {
    throw new Error('El intervalo y la fecha de revisión de enlaces deben ser válidos.');
  }
  const snapshot = await db
    .collection('monitores')
    .where('tipo', '==', 'linkAuditor')
    .where('status', 'in', ['PROCESADO', 'ERROR'])
    .get();
  let queued = 0;
  for (const monitor of snapshot.docs) {
    if (!isLinkAuditDue(monitor.data(), now, intervalMs)) continue;
    const updated = await db.runTransaction(async (transaction) => {
      const current = await transaction.get(monitor.ref);
      const data = current.data();
      if (!current.exists || !data || !isLinkAuditDue(data, now, intervalMs)) return false;
      transaction.update(monitor.ref, {
        status: 'PENDIENTE',
        fechaActualizacion: Timestamp.fromDate(now),
      });
      return true;
    });
    if (updated) queued += 1;
  }
  return queued;
}
