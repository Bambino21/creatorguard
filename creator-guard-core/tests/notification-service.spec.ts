import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationService } from '../services/notification-service';

const { addAlertMock, collectionMock, firestoreMock } = vi.hoisted(() => {
  const addAlertMock = vi.fn();
  const collectionMock = vi.fn(() => ({ add: addAlertMock }));
  return {
    addAlertMock,
    collectionMock,
    firestoreMock: { collection: collectionMock },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  addAlertMock.mockResolvedValue({ id: 'alert-1' });
  NotificationService.configureFirestore(firestoreMock as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('NotificationService.sendAlert', () => {
  it('sends the alert to Discord and Telegram when both are configured', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.test/webhook');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'chat-1');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await NotificationService.sendAlert(
      'user-1',
      'Price changed',
      'Price is now 120 MXN.',
      { tipo: 'price_watchdog', url: 'https://example.com/product' },
    );

    expect(collectionMock).toHaveBeenCalledWith('alertas');
    expect(addAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        tipo: 'price_watchdog',
        mensaje: 'Price is now 120 MXN.',
        url: 'https://example.com/product',
        leida: false,
        createdAt: expect.anything(),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://discord.test/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '**Price changed**\nPrice is now 120 MXN.' }),
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://api.telegram.org/bottest-token/sendMessage',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: 'chat-1',
          text: '*Price changed*\nPrice is now 120 MXN.',
          parse_mode: 'Markdown',
        }),
      },
    );
  });

  it('still sends to Telegram when Discord fails', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.test/webhook');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'chat-1');
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('Discord unavailable'))
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      NotificationService.sendAlert('user-1', 'Alert', 'Message'),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('still sends to Discord when Telegram fails', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.test/webhook');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'chat-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockRejectedValueOnce(new Error('Telegram unavailable'));
    vi.stubGlobal('fetch', fetchMock);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      NotificationService.sendAlert('user-1', 'Alert', 'Message'),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('skips sending when no platform credentials are configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await NotificationService.sendAlert('user-1', 'Alert', 'Message');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(addAlertMock).toHaveBeenCalledOnce();
  });
});
