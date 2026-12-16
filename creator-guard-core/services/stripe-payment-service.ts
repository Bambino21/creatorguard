
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';

const STRIPE_API_URL = 'https://api.stripe.com/v1/checkout/sessions';
const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;
const STRIPE_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_CHECKOUT_SUCCESS_URL = 'https://creatorguard-2f508.web.app/?payment=success';
const DEFAULT_CHECKOUT_CANCEL_URL = 'https://creatorguard-2f508.web.app/?payment=cancel';

export interface CheckoutSessionResult {
  id: string;
  url: string;
  simulated: boolean;
}

interface StripeCheckoutSession {
  id?: unknown;
  url?: unknown;
}

interface StripeEvent {
  type?: unknown;
  data?: {
    object?: StripeEventObject;
  };
}

interface StripeEventObject {
  id?: unknown;
  client_reference_id?: unknown;
  customer?: unknown;
  subscription?: unknown;
  metadata?: { userId?: unknown; plan?: unknown };
  parent?: {
    subscription_details?: {
      subscription?: unknown;
      metadata?: { userId?: unknown };
    };
  };
}

function isPlaceholder(value: string | undefined): boolean {
  return (
    !value ||
    /^(your_|tu_|placeholder|replace_me)|placeholder|example|dummy|sk_test_x{3,}/i.test(
      value.trim(),
    ) ||
    value.trim().length === 0
  );
}

function getTrimmedEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

export function sanitizeStripeErrorMessage(message: string): string {
  const secretKey = getTrimmedEnv('STRIPE_SECRET_KEY');
  return message
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+\b/gi, '[REDACTED_STRIPE_KEY]')
    .replace(/\bwhsec_[A-Za-z0-9_]+\b/gi, '[REDACTED_STRIPE_SECRET]')
    .replace(secretKey ?? '\u0000', '[REDACTED_STRIPE_KEY]');
}

function getRawPayload(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  if (Buffer.isBuffer(payload)) {
    return payload.toString('utf8');
  }
  return JSON.stringify(payload);
}

function getCheckoutRedirectUrl(
  configuredUrl: string | undefined,
  fallback: string,
): string {
  return configuredUrl?.trim() || fallback;
}

function getStripeId(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  if (value !== null && typeof value === 'object' && 'id' in value) {
    return getStripeId(value.id);
  }
  return undefined;
}

async function getStripeErrorMessage(response: Response): Promise<string> {
  const stripeResponse: unknown = await response.json().catch(() => undefined);
  const stripeMessage =
    stripeResponse !== null &&
    typeof stripeResponse === 'object' &&
    'error' in stripeResponse &&
    stripeResponse.error !== null &&
    typeof stripeResponse.error === 'object' &&
    'message' in stripeResponse.error &&
    typeof stripeResponse.error.message === 'string'
      ? stripeResponse.error.message.trim()
      : '';
  return sanitizeStripeErrorMessage(stripeMessage || `Stripe returned HTTP ${response.status}.`);
}

async function resolveCheckoutPriceId(priceId: string, secretKey: string): Promise<string> {
  if (!priceId.startsWith('prod_')) {
    return priceId;
  }

  const pricesUrl = new URL('https://api.stripe.com/v1/prices');
  pricesUrl.searchParams.set('product', priceId);
  pricesUrl.searchParams.set('active', 'true');
  pricesUrl.searchParams.set('limit', '1');
  const response = await fetch(pricesUrl.toString(), {
    method: 'GET',
    headers: { Authorization: `Bearer ${secretKey}` },
    signal: AbortSignal.timeout(STRIPE_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(await getStripeErrorMessage(response));
  }

  const result: unknown = await response.json();
  const prices =
    result !== null && typeof result === 'object' && 'data' in result && Array.isArray(result.data)
      ? result.data
      : [];
  const activePrice = prices.find(
    (price): price is { id: string; active: true } =>
      price !== null &&
      typeof price === 'object' &&
      'id' in price &&
      typeof price.id === 'string' &&
      price.id.startsWith('price_') &&
      'active' in price &&
      price.active === true,
  );
  if (!activePrice) {
    throw new Error(`No active Stripe price found for product ${priceId}.`);
  }
  return activePrice.id;
}

function verifyStripeSignature(
  rawPayload: string,
  signatureHeader: string,
  secret: string,
): boolean {
  const entries = signatureHeader.split(',').map((part) => part.trim().split('=', 2));
  const timestampText = entries.find(([key]) => key === 't')?.[1];
  const signatures = entries.filter(([key]) => key === 'v1').map(([, value]) => value);
  const timestamp = Number(timestampText);
  if (
    !Number.isInteger(timestamp) ||
    signatures.length === 0 ||
    Math.abs(Math.floor(Date.now() / 1000) - timestamp) > STRIPE_SIGNATURE_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${rawPayload}`, 'utf8')
    .digest();

  return signatures.some((signature) => {
    if (!/^[\da-f]{64}$/i.test(signature)) {
      return false;
    }
    const provided = Buffer.from(signature, 'hex');
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  });
}

export class StripePaymentService {
  private static firestore: Firestore | undefined;

  static configureFirestore(db: Firestore): void {
    this.firestore = db;
  }

  static async createCheckoutSession(
    userId: string,
    priceId: string,
    requestOrigin?: string,
    plan: 'creator' | 'pro' = 'creator',
  ): Promise<CheckoutSessionResult | null> {
    try {
      if (!userId.trim() || !priceId.trim()) {
        throw new Error('userId y priceId son obligatorios para crear el Checkout.');
      }

      const secretKey = getTrimmedEnv('STRIPE_SECRET_KEY');
      const isDevelopment = process.env.NODE_ENV !== 'production';
      if (isPlaceholder(secretKey)) {
        if (!isDevelopment) {
          throw new Error('Stripe configuration error: STRIPE_SECRET_KEY is missing or invalid.');
        }

        const id = `cs_test_simulated_${randomUUID().replaceAll('-', '')}`;
        const checkoutUrl = new URL('http://localhost:4242/checkout');
        checkoutUrl.searchParams.set('session_id', id);
        checkoutUrl.searchParams.set('user_id', userId);
        checkoutUrl.searchParams.set('price_id', priceId);
        console.info(`Checkout simulado generado para el usuario ${userId}.`);
        return { id, url: checkoutUrl.toString(), simulated: true };
      }

      if (!secretKey?.startsWith('sk_test_') && !secretKey?.startsWith('sk_live_')) {
        throw new Error('Stripe configuration error: STRIPE_SECRET_KEY is missing or invalid.');
      }

      const originUrl = requestOrigin?.trim().replace(/\/+$/, '');
      const successUrl = getCheckoutRedirectUrl(
        getTrimmedEnv('STRIPE_SUCCESS_URL'),
        originUrl ? `${originUrl}/?payment=success` : DEFAULT_CHECKOUT_SUCCESS_URL,
      );
      const cancelUrl = getCheckoutRedirectUrl(
        getTrimmedEnv('STRIPE_CANCEL_URL'),
        originUrl ? `${originUrl}/?payment=cancel` : DEFAULT_CHECKOUT_CANCEL_URL,
      );
      const checkoutPriceId = await resolveCheckoutPriceId(priceId, secretKey);
      const form = new URLSearchParams({
        mode: 'subscription',
        'line_items[0][price]': checkoutPriceId,
        'line_items[0][quantity]': '1',
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference_id: userId,
        'metadata[userId]': userId,
        'subscription_data[metadata][userId]': userId,
        'metadata[plan]': plan,
        'subscription_data[metadata][plan]': plan,
      });

      const response = await fetch(STRIPE_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(STRIPE_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(await getStripeErrorMessage(response));
      }

      const session = (await response.json()) as StripeCheckoutSession;
      if (typeof session.id !== 'string' || typeof session.url !== 'string') {
        throw new Error('La respuesta de Stripe no contiene un ID y una URL de Checkout válidos.');
      }
      return { id: session.id, url: session.url, simulated: false };
    } catch (error: unknown) {
      if (error instanceof Error) {
        console.error('No se pudo crear la sesión de Checkout de Stripe:', error.message);
        throw error;
      }
      console.error('No se pudo crear la sesión de Checkout de Stripe por un error desconocido.');
      throw new Error('Stripe Checkout failed due to an unknown error.');
    }
  }

  static async handleWebhookEvent(payload: unknown, signature: string): Promise<boolean> {
    try {
      const secret = getTrimmedEnv('STRIPE_WEBHOOK_SECRET');
      if (!secret || isPlaceholder(secret)) {
        console.error('STRIPE_WEBHOOK_SECRET no está configurada; se rechaza el evento.');
        return false;
      }

      const rawPayload = getRawPayload(payload);
      if (!verifyStripeSignature(rawPayload, signature, secret)) {
        console.error('Firma del webhook de Stripe inválida o vencida.');
        return false;
      }

      const event = JSON.parse(rawPayload) as StripeEvent;
      const eventType = event.type;
      if (
        eventType !== 'checkout.session.completed' &&
        eventType !== 'customer.subscription.deleted' &&
          eventType !== 'invoice.payment_failed' &&
          eventType !== 'invoice.paid'
      ) {
        console.info(`Evento de Stripe verificado y no procesado: ${String(event.type)}.`);
        return true;
      }

      const session = event.data?.object;
      if (!this.firestore) {
        throw new Error('Firestore no está configurado para procesar webhooks de Stripe.');
      }

      if (eventType === 'checkout.session.completed') {
        const userId =
          typeof session?.client_reference_id === 'string'
            ? session.client_reference_id
            : session?.metadata?.userId;
        if (typeof userId !== 'string' || !userId.trim()) {
          throw new Error('El Checkout completado no contiene un userId válido.');
        }
        const plan = session?.metadata?.plan;
        if (plan !== undefined && plan !== 'creator' && plan !== 'pro') {
          throw new Error('El Checkout completado contiene un plan inválido.');
        }

        const subscriptionData: Record<string, unknown> = {
          isPremium: true,
          plan: plan ?? 'creator',
          subscriptionStatus: 'active',
          subscriptionUpdatedAt: FieldValue.serverTimestamp(),
        };
        const checkoutSessionId = getStripeId(session?.id);
        const customerId = getStripeId(session?.customer);
        const subscriptionId = getStripeId(session?.subscription);
        if (checkoutSessionId) {
          subscriptionData['stripeCheckoutSessionId'] = checkoutSessionId;
        }
        if (customerId) {
          subscriptionData['stripeCustomerId'] = customerId;
        }
        if (subscriptionId) {
          subscriptionData['stripeSubscriptionId'] = subscriptionId;
        }

        await this.firestore
          .collection('users')
          .doc(userId)
          .set(subscriptionData, { merge: true });
        console.info(`Suscripción activada en Firestore para el usuario ${userId}.`);
        return true;
      }

      const userIdHint =
        session?.metadata?.userId ??
        session?.parent?.subscription_details?.metadata?.userId;
      const subscriptionId =
        eventType === 'customer.subscription.deleted'
          ? getStripeId(session?.id)
          : getStripeId(session?.subscription) ??
            getStripeId(session?.parent?.subscription_details?.subscription);
      if (eventType === 'invoice.paid' && !subscriptionId) {
        console.info('Se ignoró un evento invoice.paid que no pertenece a una suscripción.');
        return true;
      }
      const customerId = getStripeId(session?.customer);
      let userId =
        typeof userIdHint === 'string' && userIdHint.trim() ? userIdHint.trim() : undefined;
      const users = this.firestore.collection('users');
      if (!userId && subscriptionId) {
        const matchingSubscription = await users
          .where('stripeSubscriptionId', '==', subscriptionId)
          .limit(1)
          .get();
        const matchingUser = matchingSubscription.docs[0];
        userId = matchingUser?.id;
      }
      if (!userId && customerId) {
        const matchingCustomer = await users
          .where('stripeCustomerId', '==', customerId)
          .limit(1)
          .get();
        const matchingUser = matchingCustomer.docs[0];
        userId = matchingUser?.id;
      }
      if (!userId) {
        throw new Error(`No se pudo identificar al usuario del evento ${String(eventType)}.`);
      }

      if (subscriptionId || customerId) {
        const userSnapshot = await users.doc(userId).get();
        const userData = userSnapshot.exists ? userSnapshot.data() : undefined;
        const storedSubscriptionId = getStripeId(userData?.['stripeSubscriptionId']);
        const storedCustomerId = getStripeId(userData?.['stripeCustomerId']);
        if (
          (subscriptionId && storedSubscriptionId && subscriptionId !== storedSubscriptionId) ||
          (customerId && storedCustomerId && customerId !== storedCustomerId)
        ) {
          console.info(
            `Se ignoró el evento ${String(eventType)} de una suscripción anterior para ${userId}.`,
          );
          return true;
        }
      }

      const subscriptionData: Record<string, unknown> = {
        isPremium: eventType === 'invoice.paid',
        subscriptionStatus:
          eventType === 'customer.subscription.deleted'
            ? 'canceled'
            : eventType === 'invoice.paid'
              ? 'active'
              : 'past_due',
        subscriptionUpdatedAt: FieldValue.serverTimestamp(),
      };
      if (customerId) {
        subscriptionData['stripeCustomerId'] = customerId;
      }
      if (subscriptionId) {
        subscriptionData['stripeSubscriptionId'] = subscriptionId;
      }
      await users.doc(userId).set(subscriptionData, { merge: true });
      console.info(
        `Suscripción ${subscriptionData['subscriptionStatus']} en Firestore para el usuario ${userId}.`,
      );
      return true;
    } catch (error: unknown) {
      console.error('No se pudo procesar el webhook de Stripe:', error);
      return false;
    }
  }
}
