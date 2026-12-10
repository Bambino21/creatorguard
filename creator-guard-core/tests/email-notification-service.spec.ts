import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendNotificationEmail } from '../services/email-notification-service';

const message = {
  to: 'creator@example.com',
  subject: 'Aviso de contrato',
  text: 'Tu contrato vence pronto.',
  idempotencyKey: 'contract/123/2026-06-07',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('notification emails', () => {
  it('sends an idempotent email with an explicit timeout', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const result = await sendNotificationEmail(message, {
      apiKey: 'test-key', from: 'Vidoo <no-reply@example.com>', fetcher,
    });
    expect(result).toBe('sent');
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(options.headers['Idempotency-Key']).toBe(message.idempotencyKey);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(options.body)).toEqual({
      from: 'Vidoo <no-reply@example.com>',
      to: ['creator@example.com'],
      subject: message.subject,
      text: message.text,
    });
  });

  it('reports an unconfigured provider without making a request', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('RESEND_FROM_EMAIL', '');
    const fetcher = vi.fn();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await expect(sendNotificationEmail(message, { fetcher })).resolves.toBe('not_configured');
    expect(info).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects partial configuration, invalid input and provider errors', async () => {
    vi.stubEnv('RESEND_FROM_EMAIL', '');
    await expect(sendNotificationEmail(message, { apiKey: 'test-key' }))
      .rejects.toThrow('RESEND_API_KEY y RESEND_FROM_EMAIL');
    await expect(sendNotificationEmail({ ...message, idempotencyKey: 'contains spaces' }, {
      apiKey: 'test-key', from: 'no-reply@example.com',
    })).rejects.toThrow('no son válidos');
    await expect(sendNotificationEmail(message, {
      apiKey: 'test-key', from: 'no-reply@example.com',
      fetcher: vi.fn().mockResolvedValue({ ok: false, status: 429 }),
    })).rejects.toThrow('HTTP 429');
  });
});
