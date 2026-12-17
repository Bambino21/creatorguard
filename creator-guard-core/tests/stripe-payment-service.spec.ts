import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StripePaymentService } from '../services/stripe-payment-service';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function signWebhookEvent(event: Record<string, unknown>, secret: string): {
  payload: string;
  signature: string;
} {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return { payload, signature: `t=${timestamp},v1=${digest}` };
}

describe('StripePaymentService', () => {
  it('records the selected plan in checkout and subscription metadata', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ id: 'cs_123', url: 'https://checkout.stripe.com/session' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await StripePaymentService.createCheckoutSession('creator-1', 'price_pro', undefined, 'pro');
    const form = new URLSearchParams(fetchMock.mock.calls[0]?.[1]?.body as string);
    expect(form.get('metadata[plan]')).toBe('pro');
    expect(form.get('subscription_data[metadata][plan]')).toBe('pro');
  });

  it.each(['creator', 'pro'])('saves the signed checkout plan %s', async (plan) => {
    const secret = 'whsec_test_secret';
    const set = vi.fn().mockResolvedValue(undefined);
    StripePaymentService.configureFirestore({
      collection: vi.fn().mockReturnValue({ doc: vi.fn().mockReturnValue({ set }) }),
    } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    const event = signWebhookEvent({
      type: 'checkout.session.completed',
      data: { object: { client_reference_id: 'user-1', metadata: { plan } } },
    }, secret);
    expect(await StripePaymentService.handleWebhookEvent(event.payload, event.signature)).toBe(true);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ plan, isPremium: true }), { merge: true });
  });

  it('rejects signed checkout events with an invalid plan', async () => {
    const secret = 'whsec_test_secret';
    const set = vi.fn();
    StripePaymentService.configureFirestore({
      collection: vi.fn().mockReturnValue({ doc: vi.fn().mockReturnValue({ set }) }),
    } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const event = signWebhookEvent({
      type: 'checkout.session.completed',
      data: { object: { client_reference_id: 'user-1', metadata: { plan: 'invalid' } } },
    }, secret);
    expect(await StripePaymentService.handleWebhookEvent(event.payload, event.signature)).toBe(false);
    expect(set).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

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

  it('uses the production app URLs when success and cancel URLs are not configured', async () => {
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
      'https://some-other-origin.example/path',
    );

    const body = new URLSearchParams(fetchMock.mock.calls[0]?.[1]?.body as string);
    expect(body.get('success_url')).toBe('https://some-other-origin.example/path/?payment=success');
    expect(body.get('cancel_url')).toBe('https://some-other-origin.example/path/?payment=cancel');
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
          customer: 'cus_creator_1',
          subscription: 'sub_creator_1',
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
        isPremium: true,
        subscriptionStatus: 'active',
        stripeCheckoutSessionId: 'cs_test_123',
        stripeCustomerId: 'cus_creator_1',
        stripeSubscriptionId: 'sub_creator_1',
      }),
      { merge: true },
    );
  });

  it('revokes Premium when a signed subscription deletion event identifies the user', async () => {
    const secret = 'whsec_test_secret';
    const set = vi.fn().mockResolvedValue(undefined);
    const doc = vi.fn().mockReturnValue({
      set,
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          stripeCustomerId: 'cus_creator_1',
          stripeSubscriptionId: 'sub_creator_1',
        }),
      }),
    });
    const users = { doc, where: vi.fn() };
    const collection = vi.fn().mockReturnValue(users);
    StripePaymentService.configureFirestore({ collection } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    const webhook = signWebhookEvent(
      {
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_creator_1',
            customer: 'cus_creator_1',
            metadata: { userId: 'creator-1' },
          },
        },
      },
      secret,
    );

    await expect(
      StripePaymentService.handleWebhookEvent(webhook.payload, webhook.signature),
    ).resolves.toBe(true);

    expect(collection).toHaveBeenCalledWith('users');
    expect(doc).toHaveBeenCalledWith('creator-1');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        isPremium: false,
        subscriptionStatus: 'canceled',
        stripeCustomerId: 'cus_creator_1',
        stripeSubscriptionId: 'sub_creator_1',
      }),
      { merge: true },
    );
  });

  it('ignores a deletion event for an old subscription after a replacement is active', async () => {
    const secret = 'whsec_test_secret';
    const set = vi.fn().mockResolvedValue(undefined);
    const doc = vi.fn().mockReturnValue({
      set,
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          stripeCustomerId: 'cus_creator_1',
          stripeSubscriptionId: 'sub_new',
        }),
      }),
    });
    const users = { doc, where: vi.fn() };
    const collection = vi.fn().mockReturnValue(users);
    StripePaymentService.configureFirestore({ collection } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    const webhook = signWebhookEvent(
      {
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_old',
            customer: 'cus_creator_1',
            metadata: { userId: 'creator-1' },
          },
        },
      },
      secret,
    );

    await expect(
      StripePaymentService.handleWebhookEvent(webhook.payload, webhook.signature),
    ).resolves.toBe(true);

    expect(set).not.toHaveBeenCalled();
  });

  it('revokes Premium after a signed failed invoice using the stored subscription ID', async () => {
    const secret = 'whsec_test_secret';
    const set = vi.fn().mockResolvedValue(undefined);
    const doc = vi.fn().mockReturnValue({
      set,
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          stripeCustomerId: 'cus_creator_2',
          stripeSubscriptionId: 'sub_creator_2',
        }),
      }),
    });

    const get = vi.fn().mockResolvedValue({ docs: [{ id: 'creator-2' }] });
    const limit = vi.fn().mockReturnValue({ get });
    const where = vi.fn().mockReturnValue({ limit });
    const users = { doc, where };
    const collection = vi.fn().mockReturnValue(users);
    StripePaymentService.configureFirestore({ collection } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    const webhook = signWebhookEvent(
      {
        type: 'invoice.payment_failed',
        data: {
          object: {
            customer: 'cus_creator_2',
            subscription: 'sub_creator_2',
          },
        },
      },
      secret,
    );

    await expect(
      StripePaymentService.handleWebhookEvent(webhook.payload, webhook.signature),
    ).resolves.toBe(true);

    expect(where).toHaveBeenCalledWith('stripeSubscriptionId', '==', 'sub_creator_2');
    expect(doc).toHaveBeenCalledWith('creator-2');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        isPremium: false,
        subscriptionStatus: 'past_due',
        stripeCustomerId: 'cus_creator_2',
        stripeSubscriptionId: 'sub_creator_2',
      }),
      { merge: true },
    );
  });

  it('reactivates Premium after a signed subscription invoice is paid', async () => {
    const secret = 'whsec_test_secret';
    const set = vi.fn().mockResolvedValue(undefined);
    const userReference = {
      set,
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          stripeCustomerId: 'cus_creator_paid',
          stripeSubscriptionId: 'sub_creator_paid',
          isPremium: false,
          subscriptionStatus: 'past_due',
        }),
      }),
    };
    const doc = vi.fn().mockReturnValue(userReference);
    const get = vi.fn().mockResolvedValue({ docs: [{ id: 'creator-paid' }] });
    const limit = vi.fn().mockReturnValue({ get });
    const where = vi.fn().mockReturnValue({ limit });
    const collection = vi.fn().mockReturnValue({ doc, where });
    StripePaymentService.configureFirestore({ collection } as never);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    const webhook = signWebhookEvent(
      {
        type: 'invoice.paid',
        data: {
          object: {
            customer: 'cus_creator_paid',
            subscription: 'sub_creator_paid',
          },
        },
      },
      secret,
    );

    await expect(
      StripePaymentService.handleWebhookEvent(webhook.payload, webhook.signature),
    ).resolves.toBe(true);

    expect(where).toHaveBeenCalledWith('stripeSubscriptionId', '==', 'sub_creator_paid');
    expect(doc).toHaveBeenCalledWith('creator-paid');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        isPremium: true,
        subscriptionStatus: 'active',
        stripeCustomerId: 'cus_creator_paid',
        stripeSubscriptionId: 'sub_creator_paid',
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
