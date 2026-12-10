import { describe, expect, it } from 'vitest';
import { getContractReminder } from '../contract-reminder-schedule';

describe('contract reminder schedule', () => {
  const expiry = new Date('2026-06-10T18:00:00Z');

  it('schedules alerts three days before, on the day, and every seven days afterward', () => {
    expect(getContractReminder(expiry, new Date('2026-06-07T18:00:00Z'), 'active')).toBe('three_days');
    expect(getContractReminder(expiry, new Date('2026-06-10T18:00:00Z'), 'active')).toBe('due_today');
    expect(getContractReminder(expiry, new Date('2026-06-17T18:00:00Z'), 'expired')).toBe('overdue');
    expect(getContractReminder(expiry, new Date('2026-06-24T18:00:00Z'), 'expired')).toBe('overdue');
    expect(getContractReminder(expiry, new Date('2026-06-18T18:00:00Z'), 'expired')).toBeNull();
    expect(getContractReminder(expiry, new Date('2026-06-17T18:00:00Z'), 'completed')).toBeNull();
  });

  it('uses the Mexico City calendar date, not the UTC day', () => {
    const now = new Date('2026-06-11T03:00:00Z');
    expect(getContractReminder(expiry, now, 'active')).toBe('due_today');
    expect(getContractReminder(expiry, new Date('2026-06-11T06:00:00Z'), 'active')).toBeNull();
  });

  it('rejects invalid dates rather than scheduling an alert', () => {
    expect(() => getContractReminder(new Date('invalid'), expiry, 'active')).toThrow();
    expect(() => getContractReminder(expiry, new Date('invalid'), 'active')).toThrow();
  });
});
