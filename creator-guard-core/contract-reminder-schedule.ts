const MEXICO_CITY = 'America/Mexico_City';
const DAY_MS = 24 * 60 * 60 * 1000;
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: MEXICO_CITY,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export type ContractReminder = 'three_days' | 'due_today' | 'overdue';

function calendarDay(date: Date): number {
  if (!Number.isFinite(date.getTime())) throw new Error('La fecha del contrato no es válida.');
  const parts = dateFormatter.formatToParts(date);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

export function getContractReminder(
  endDate: Date,
  now: Date,
  status: 'active' | 'pending' | 'expired' | 'completed',
): ContractReminder | null {
  if (status === 'completed') return null;
  const daysUntilDue = calendarDay(endDate) - calendarDay(now);
  if (daysUntilDue === 3) return 'three_days';
  if (daysUntilDue === 0) return 'due_today';
  if (daysUntilDue < 0 && -daysUntilDue % 7 === 0) return 'overdue';
  return null;
}
