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
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local');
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

  it('rejects live keys and does not request Stripe', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_not-allowed');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      StripePaymentService.createCheckoutSession('creator-1', 'price-test'),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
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
