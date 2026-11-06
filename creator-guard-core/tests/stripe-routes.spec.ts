import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStripeRouter } from '../stripe-routes';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

async function postCheckout(
  router: ReturnType<typeof createStripeRouter>,
  options: { token?: string; body: Record<string, unknown> },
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
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: JSON.stringify(options.body),
  });
}

afterEach(async () => {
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
  it('creates a checkout session for the authenticated user', async () => {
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

  it('returns a descriptive server error when checkout creation fails', async () => {
    const router = createStripeRouter(
      vi.fn().mockResolvedValue({ uid: 'creator-1' }),
      vi.fn().mockResolvedValue(null),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await postCheckout(router, {
      token: 'valid-token',
      body: { userId: 'creator-1', priceId: 'price-monthly' },
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: 'Error al generar la sesión de pago',
    });
  });
});
