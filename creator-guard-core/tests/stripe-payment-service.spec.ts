import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StripePaymentService } from '../services/stripe-payment-service';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('StripePaymentService', () => {
  it('creates a simulated checkout URL without making a network request when no key is set', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const session = await StripePaymentService.createCheckoutSession('creator-1', 'price-test');

    expect(session?.simulated).toBe(true);
    expect(session?.id).toMatch(/^cs_test_simulated_[a-f0-9]+$/);
    const checkoutUrl = new URL(session?.url ?? 'http://invalid');
    expect(checkoutUrl.origin).toBe('http://localhost:4242');
    expect(checkoutUrl.searchParams.get('user_id')).toBe('creator-1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a placeholder Stripe test key as simulated configuration', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_placeholder');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const session = await StripePaymentService.createCheckoutSession('creator-1', 'price-test');

    expect(session?.simulated).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a real test-mode session when configured with a test key', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('STRIPE_SECRET_KEY', '  sk_test_local \r\n');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_123', url: 'https://checkout.stripe.test/session' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'price-test'),
    ).resolves.toEqual({
      id: 'cs_test_123',
      url: 'https://checkout.stripe.test/session',
      simulated: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(fetchMock.mock.calls[0]?.[1]?.headers.Authorization).toBe('Bearer sk_test_local');
  });

  it('resolves a product ID to its active price before creating Checkout', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ id: 'price_active_123', active: true }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'cs_test_123',
          url: 'https://checkout.stripe.test/session',
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'prod_Vg8714mAyk7GmS'),
    ).resolves.toMatchObject({ id: 'cs_test_123', simulated: false });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.stripe.com/v1/prices?product=prod_Vg8714mAyk7GmS&active=true&limit=1',
    );
    const checkoutBody = new URLSearchParams(fetchMock.mock.calls[1]?.[1]?.body as string);
    expect(checkoutBody.get('line_items[0][price]')).toBe('price_active_123');
  });

  it('returns Stripe API error details while redacting the secret key', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_private_key');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        error: { message: 'Invalid API Key provided: sk_test_private_key' },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'price-test'),
    ).rejects.toThrow('Invalid API Key provided: [REDACTED_STRIPE_KEY]');
    expect(errorSpy).toHaveBeenCalledWith(
      'No se pudo crear la sesión de Checkout de Stripe:',
      'Invalid API Key provided: [REDACTED_STRIPE_KEY]',
    );
  });

  it('uses configured success and cancel URLs for Checkout', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local');
    vi.stubEnv(
      'STRIPE_SUCCESS_URL',
      '  https://creator.example/payment/success?session_id={CHECKOUT_SESSION_ID} \r\n',
    );
    vi.stubEnv('STRIPE_CANCEL_URL', '  https://creator.example/payment/cancel \r\n');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_123', url: 'https://checkout.stripe.com/session' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await StripePaymentService.createCheckoutSession('creator-1', 'price-test');

    const body = new URLSearchParams(fetchMock.mock.calls[0]?.[1]?.body as string);
    expect(body.get('success_url')).toBe(
      'https://creator.example/payment/success?session_id={CHECKOUT_SESSION_ID}',
    );
    expect(body.get('cancel_url')).toBe('https://creator.example/payment/cancel');
  });

  it('falls back to a safe request origin or localhost:4201', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local');
    vi.stubEnv('STRIPE_SUCCESS_URL', '');
    vi.stubEnv('STRIPE_CANCEL_URL', '');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_123', url: 'https://checkout.stripe.com/session' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await StripePaymentService.createCheckoutSession(
      'creator-1',
      'price-test',
      'https://creator.example/path?ignored=true',
    );

    let body = new URLSearchParams(fetchMock.mock.calls[0]?.[1]?.body as string);
    expect(body.get('success_url')).toBe(
      'https://creator.example/payment/success?session_id={CHECKOUT_SESSION_ID}',
    );
    expect(body.get('cancel_url')).toBe('https://creator.example/payment/cancel');

    fetchMock.mockClear();
    await StripePaymentService.createCheckoutSession(
      'creator-1',
      'price-test',
      'javascript:alert(1)',
    );

    body = new URLSearchParams(fetchMock.mock.calls[0]?.[1]?.body as string);
    expect(body.get('success_url')).toBe(
      'http://localhost:4201/payment/success?session_id={CHECKOUT_SESSION_ID}',
    );
    expect(body.get('cancel_url')).toBe('http://localhost:4201/payment/cancel');
  });

  it('creates a test-mode Checkout session in production when configured with a test key', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_123', url: 'https://checkout.stripe.test/session' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'price-test'),
    ).resolves.toMatchObject({ id: 'cs_test_123', simulated: false });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('rejects a Stripe secret key with an unsupported prefix', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'invalid_key');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'price-test'),
    ).rejects.toThrow('Stripe configuration error: STRIPE_SECRET_KEY is missing or invalid.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a live-mode Checkout session in production when configured with a live key', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_configured');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_live_123', url: 'https://checkout.stripe.com/c/pay/session-1' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'price-live'),
    ).resolves.toMatchObject({ id: 'cs_live_123', simulated: false });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('activates the user subscription only for a valid signed completion event', async () => {
    const secret = 'whsec_test_secret';
    const now = Math.floor(Date.now() / 1000);
    const rawPayload = JSON.stringify({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_123',
          client_reference_id: 'creator-1',
        },
      },
    });
    const digest = createHmac('sha256', secret).update(`${now}.${rawPayload}`).digest('hex');
    const signature = `t=${now},v1=${digest}`;
    const set = vi.fn().mockResolvedValue(undefined);
    const doc = vi.fn().mockReturnValue({ set });
    const collection = vi.fn().mockReturnValue({ doc });
    StripePaymentService.configureFirestore({ collection } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);

    await expect(StripePaymentService.handleWebhookEvent(rawPayload, signature)).resolves.toBe(
      true,
    );

    expect(collection).toHaveBeenCalledWith('users');
    expect(doc).toHaveBeenCalledWith('creator-1');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionStatus: 'active',
        stripeCheckoutSessionId: 'cs_test_123',
      }),
      { merge: true },
    );
  });

  it('does not update Firestore for an invalid webhook signature', async () => {
    const set = vi.fn();
    const doc = vi.fn().mockReturnValue({ set });
    const collection = vi.fn().mockReturnValue({ doc });
    StripePaymentService.configureFirestore({ collection } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_test_secret');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } });

    await expect(StripePaymentService.handleWebhookEvent(payload, 't=1,v1=invalid')).resolves.toBe(
      false,
    );
    expect(set).not.toHaveBeenCalled();
  });
});
