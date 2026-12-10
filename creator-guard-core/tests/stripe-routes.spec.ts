import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStripeRouter, createStripeWebhookRouter } from '../stripe-routes';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

async function postCheckout(
  router: ReturnType<typeof createStripeRouter>,
  options: { token?: string; origin?: string; body: Record<string, unknown> },
): Promise<Response> {
  const app = express();
  app.use(express.json());
  app.use('/api/stripe', router);
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}/api/stripe/create-checkout-session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(options.origin ? { Origin: options.origin } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: JSON.stringify(options.body),
  });
}

async function postWebhook(
  router: ReturnType<typeof createStripeWebhookRouter> | ReturnType<typeof createStripeRouter>,
  payload: string,
  direct = false,
): Promise<Response> {
  const app = express();
  app.use(['/api/stripe/webhook', '/webhook'], express.raw({ type: 'application/json' }));
  app.use(express.json());
  app.use(direct ? '/webhook' : '/api/stripe', router);
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}${direct ? '/webhook' : '/api/stripe/webhook'}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': 't=1,v1=test-signature',
    },
    body: payload,
  });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe('POST /api/stripe/create-checkout-session', () => {
  it.each([
    { plan: 'creator', price: 'price_creator' },
    { plan: 'pro', price: 'price_pro' },
  ])('uses the server price for $plan with the authenticated user', async ({ plan, price }) => {
    vi.stubEnv('STRIPE_PRICE_ID_CREATOR', 'price_creator');
    vi.stubEnv('STRIPE_PRICE_ID_PRO', 'price_pro');
    const checkout = vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/session' });
    const router = createStripeRouter(vi.fn().mockResolvedValue({ uid: 'user-1' }), checkout);
    const response = await postCheckout(router, { token: 'valid', body: { plan } });
    expect(response.status).toBe(200);
    expect(checkout).toHaveBeenCalledWith('user-1', price, undefined, plan);
  });

  it('uses the legacy price for creator and never falls back for pro', async () => {
    vi.stubEnv('STRIPE_PRICE_ID_CREATOR', '');
    vi.stubEnv('STRIPE_PRICE_ID', 'price_legacy');
    vi.stubEnv('STRIPE_PRICE_ID_PRO', '');
    const checkout = vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/session' });
    const router = createStripeRouter(vi.fn().mockResolvedValue({ uid: 'user-1' }), checkout);
    expect((await postCheckout(router, { token: 'valid', body: { plan: 'creator' } })).status).toBe(200);
    expect(checkout).toHaveBeenCalledWith('user-1', 'price_legacy', undefined, 'creator');
    expect((await postCheckout(router, { token: 'valid', body: { plan: 'pro' } })).status).toBe(400);
    expect(checkout).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid plan names and prices supplied for another plan', async () => {
    vi.stubEnv('STRIPE_PRICE_ID_CREATOR', 'price_creator');
    vi.stubEnv('STRIPE_PRICE_ID_PRO', 'price_pro');
    const checkout = vi.fn();
    const router = createStripeRouter(vi.fn().mockResolvedValue({ uid: 'user-1' }), checkout);
    expect((await postCheckout(router, { token: 'valid', body: { plan: 'free' } })).status).toBe(400);
    expect((await postCheckout(router, {
      token: 'valid', body: { plan: 'pro', priceId: 'price_creator' },
    })).status).toBe(400);
    expect(checkout).not.toHaveBeenCalled();
  });

  it('creates a checkout session for the authenticated user', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', 'price-monthly');
    const verifyIdToken = vi.fn().mockResolvedValue({ uid: 'creator-1' });
    const createCheckoutSession = vi
      .fn()
      .mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/session-1' });
    const router = createStripeRouter(verifyIdToken, createCheckoutSession);

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      url: 'https://checkout.stripe.com/c/pay/session-1',
    });
    expect(createCheckoutSession).toHaveBeenCalledWith('creator-1', 'price-monthly');
  });

  it('passes the browser origin to Checkout URL generation', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', 'price-monthly');
    const createCheckoutSession = vi
      .fn()
      .mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/session-1' });
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      createCheckoutSession,
    );

    const response = await postCheckout(router, {
      token: 'valid-token',
      origin: 'http://localhost:4201',
      body: { userId: 'creator-1', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(200);
    expect(createCheckoutSession).toHaveBeenCalledWith(
      'creator-1',
      'price-monthly',
      'http://localhost:4201',
    );
  });

  it('uses the trimmed STRIPE_PRICE_ID when the request omits priceId', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', '  price_from_render \r\n');
    const createCheckoutSession = vi
      .fn()
      .mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/session-1' });
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      createCheckoutSession,
    );

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1' },
    });

    expect(response.status).toBe(200);
    expect(createCheckoutSession).toHaveBeenCalledWith('creator-1', 'price_from_render');
  });

  it('rejects a client-supplied price different from the server-configured price', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', 'price_monthly_server');
    const createCheckoutSession = vi.fn();
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      createCheckoutSession,
    );

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1', priceId: 'price_unapproved_client' },
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'El priceId de Checkout no coincide con el plan configurado.',
    });
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('uses the server price even when the client supplies the same price', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', 'price_monthly_server');
    const createCheckoutSession = vi
      .fn()
      .mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/session-1' });
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      createCheckoutSession,
    );

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1', priceId: 'price_monthly_server' },
    });

    expect(response.status).toBe(200);
    expect(createCheckoutSession).toHaveBeenCalledWith('creator-1', 'price_monthly_server');
  });

  it('rejects requests without a Firebase ID token', async () => {
    const createCheckoutSession = vi.fn();
    const router = createStripeRouter(vi.fn(), createCheckoutSession);

    const response = await postCheckout(router, {
      body: { userId: 'creator-1', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(401);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('rejects a userId that does not match the authenticated user', async () => {
    const createCheckoutSession = vi.fn();
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      createCheckoutSession,
    );

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-2', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(403);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns the actionable checkout error while redacting secret keys', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', 'price-monthly');
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      vi.fn().mockRejectedValue(
        new Error('Stripe rejected invalid key sk_live_example_secret_123'),
      ),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(500);
    const responseBody = await response.json();
    expect(responseBody).toEqual({
      error: 'Stripe rejected invalid key [REDACTED_STRIPE_KEY]',
    });
    expect(JSON.stringify(responseBody)).not.toContain('sk_live_example_secret_123');
  });

  it('returns a useful message when the Checkout service returns no session', async () => {
    vi.stubEnv('STRIPE_PRICE_ID', 'price-monthly');
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      vi.fn().mockResolvedValue(null),
    );

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: 'Stripe no devolvió una URL de Checkout.',
    });
  });

  describe('POST /api/stripe/webhook', () => {
    it('forwards the raw request body and Stripe signature to the webhook handler', async () => {
      const handleWebhookEvent = vi.fn().mockResolvedValue(true);
      const router = createStripeRouter(vi.fn(), undefined, handleWebhookEvent);
      const payload = JSON.stringify({ type: 'checkout.session.completed' });

      const response = await postWebhook(router, payload);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ received: true });
      expect(handleWebhookEvent).toHaveBeenCalledWith(
        Buffer.from(payload),
        't=1,v1=test-signature',
      );
    });

    it('rejects webhook events that fail signature validation', async () => {
      const handleWebhookEvent = vi.fn().mockResolvedValue(false);
      const router = createStripeRouter(vi.fn(), undefined, handleWebhookEvent);

      const response = await postWebhook(router, '{"type":"checkout.session.completed"}');

      expect(response.status).toBe(400);
      expect(handleWebhookEvent).toHaveBeenCalledOnce();
    });

    it('accepts the Hosting short path /webhook as well', async () => {
      const handleWebhookEvent = vi.fn().mockResolvedValue(true);
      const router = createStripeWebhookRouter(handleWebhookEvent);
      const payload = JSON.stringify({ type: 'checkout.session.completed' });

      const response = await postWebhook(router, payload, true);

      expect(response.status).toBe(200);
      expect(handleWebhookEvent).toHaveBeenCalledWith(
        Buffer.from(payload),
        't=1,v1=test-signature',
      );
    });
  });
});
