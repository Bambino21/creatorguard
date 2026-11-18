import { Timestamp } from 'firebase-admin/firestore';

export interface PriceMeasurement {
  precio: number;
  fecha: Date | Timestamp | string;
  tienda: string;
}

export interface PriceMeasurementState {
  historialPrecios: PriceMeasurement[];
  precioAnterior: number | null;
  variacionPorcentual: number | null;
  tendenciaPrecio: 'SUBIO' | 'BAJO' | 'ESTABLE';
}

export interface PriceChangeAlert {
  userId: string;
  precioAnterior: number;
  precioActual: number;
  tienda: string;
  url: string;
  variacionPorcentual: number | null;
  tendenciaPrecio: 'SUBIO' | 'BAJO';
}

export interface PriceMeasurementResult {
  state: PriceMeasurementState;
  alert: PriceChangeAlert | null;
}

export type PriceAlertSender = (
  userId: string,
  title: string,
  message: string,
  options: { tipo: string; url: string },
) => Promise<void>;

function isValidHistoryEntry(value: unknown): value is PriceMeasurement {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const entry = value as Record<string, unknown>;
  const validDate =
    entry['fecha'] instanceof Date ||
    entry['fecha'] instanceof Timestamp ||
    typeof entry['fecha'] === 'string';
  return (
    typeof entry['precio'] === 'number' &&
    Number.isFinite(entry['precio']) &&
    validDate &&
    typeof entry['tienda'] === 'string'
  );
}

export function createPriceMeasurementResult(input: {
  currentPrice: number;
  previousPrice: unknown;
  expectedPrice: number;
  history: unknown;
  date: Date;
  store: string;
  userId: string;
  url: string;
}): PriceMeasurementResult {
  const previousPrice =
    typeof input.previousPrice === 'number' && Number.isFinite(input.previousPrice)
      ? input.previousPrice
      : input.expectedPrice;
  const variation =
    previousPrice > 0
      ? Math.round(((input.currentPrice - previousPrice) / previousPrice) * 10_000) / 100
      : null;
  const trend =
    input.currentPrice > previousPrice
      ? 'SUBIO'
      : input.currentPrice < previousPrice
        ? 'BAJO'
        : 'ESTABLE';
  const history = Array.isArray(input.history)
    ? input.history.filter(isValidHistoryEntry)
    : [];
  const measurement: PriceMeasurement = {
    precio: input.currentPrice,
    fecha: input.date,
    tienda: input.store,
  };
  const changed = input.currentPrice !== previousPrice;

  return {
    state: {
      historialPrecios: [...history, measurement].slice(-20),
      precioAnterior: previousPrice,
      variacionPorcentual: variation,
      tendenciaPrecio: trend,
    },
    alert:
      changed && input.userId.trim()
        ? {
            userId: input.userId,
            precioAnterior: previousPrice,
            precioActual: input.currentPrice,
            tienda: input.store,
            url: input.url,
            variacionPorcentual: variation,
            tendenciaPrecio: trend as 'SUBIO' | 'BAJO',
          }
        : null,
  };
}

export async function dispatchPriceChangeAlert(
  alert: PriceChangeAlert | null,
  sendAlert: PriceAlertSender,
): Promise<void> {
  if (!alert) {
    return;
  }
  const trendMessage =
    alert.variacionPorcentual === null
      ? ''
      : ` (${alert.tendenciaPrecio === 'SUBIO' ? 'subió' : 'bajó'} ${Math.abs(alert.variacionPorcentual)}%).`;
  await sendAlert(
    alert.userId,
    'Alerta de cambio de precio',
    `El precio de ${alert.url} (${alert.tienda}) cambió de ${alert.precioAnterior} a ${alert.precioActual} MXN${trendMessage}`,
    { tipo: 'price_watchdog', url: alert.url },
  );
}
