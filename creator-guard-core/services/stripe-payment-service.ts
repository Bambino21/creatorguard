
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';

const STRIPE_API_URL = 'https://api.stripe.com/v1/checkout/sessions';
const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;
const STRIPE_REQUEST_TIMEOUT_MS = 10_000;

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
    object?: {
      id?: unknown;
      client_reference_id?: unknown;
      metadata?: {
        userId?: unknown;
      };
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

function getRawPayload(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  if (Buffer.isBuffer(payload)) {
    return payload.toString('utf8');
  }
  return JSON.stringify(payload);
}

function getFrontendOrigin(requestOrigin?: string): string {
  if (requestOrigin) {
    try {
      const origin = new URL(requestOrigin);
      if (
        (origin.protocol === 'https:' || origin.protocol === 'http:') &&
        !origin.username &&
        !origin.password
      ) {
        return origin.origin;
      }
    } catch {
      console.warn('Se ignoró un Origin inválido al crear el Checkout de Stripe.');
    }
  }
  return 'http://localhost:4201';
}

function getCheckoutRedirectUrl(
  configuredUrl: string | undefined,
  fallback: string,
): string {
  return configuredUrl?.trim() || fallback;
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
  ): Promise<CheckoutSessionResult | null> {
    try {
      if (!userId.trim() || !priceId.trim()) {
        throw new Error('userId y priceId son obligatorios para crear el Checkout.');
      }

      const secretKey = process.env.STRIPE_SECRET_KEY;
      const isDevelopment = process.env.NODE_ENV !== 'production';
      if (isPlaceholder(secretKey)) {
        if (!isDevelopment) {
          console.error('STRIPE_SECRET_KEY no está configurada en producción.');
          return null;
        }

        const id = `cs_test_simulated_${randomUUID().replaceAll('-', '')}`;
        const checkoutUrl = new URL('http://localhost:4242/checkout');
        checkoutUrl.searchParams.set('session_id', id);
        checkoutUrl.searchParams.set('user_id', userId);
        checkoutUrl.searchParams.set('price_id', priceId);
        console.info(`Checkout simulado generado para el usuario ${userId}.`);
        return { id, url: checkoutUrl.toString(), simulated: true };
      }

      const requiredKeyPrefix = isDevelopment ? 'sk_test_' : 'sk_live_';
      if (!secretKey?.startsWith(requiredKeyPrefix)) {
        console.error(
          `Se rechazó la clave de Stripe: ${process.env.NODE_ENV === 'production' ? 'producción' : 'desarrollo'} requiere una clave ${requiredKeyPrefix}.`,
        );
        return null;
      }

      const frontendOrigin = getFrontendOrigin(requestOrigin);
      const successUrl = getCheckoutRedirectUrl(
        process.env.STRIPE_SUCCESS_URL,
        `${frontendOrigin}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      );
      const cancelUrl = getCheckoutRedirectUrl(
        process.env.STRIPE_CANCEL_URL,
        `${frontendOrigin}/payment/cancel`,
      );
      const form = new URLSearchParams({
        mode: 'subscription',
        'line_items[0][price]': priceId,
        'line_items[0][quantity]': '1',
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference_id: userId,
        'metadata[userId]': userId,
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
        throw new Error(`Stripe respondió con HTTP ${response.status}.`);
      }

      const session = (await response.json()) as StripeCheckoutSession;
      if (typeof session.id !== 'string' || typeof session.url !== 'string') {
        throw new Error('La respuesta de Stripe no contiene un ID y una URL de Checkout válidos.');
      }
      return { id: session.id, url: session.url, simulated: false };
    } catch (error: unknown) {
      console.error('No se pudo crear la sesión de Checkout de Stripe:', error);
      return null;
    }
  }

  static async handleWebhookEvent(payload: unknown, signature: string): Promise<boolean> {
    try {
      const secret = process.env.STRIPE_WEBHOOK_SECRET;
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
      if (event.type !== 'checkout.session.completed') {
        console.info(`Evento de Stripe verificado y no procesado: ${String(event.type)}.`);
        return true;
      }

      const session = event.data?.object;
      const userId =
        typeof session?.client_reference_id === 'string'
          ? session.client_reference_id
          : session?.metadata?.userId;
      if (typeof userId !== 'string' || !userId.trim()) {
        throw new Error('El Checkout completado no contiene un userId válido.');
      }
      if (!this.firestore) {
        throw new Error('Firestore no está configurado para procesar webhooks de Stripe.');
      }

      const subscriptionData: Record<string, unknown> = {
        subscriptionStatus: 'active',
        subscriptionUpdatedAt: FieldValue.serverTimestamp(),
      };
      if (typeof session?.id === 'string') {
        subscriptionData['stripeCheckoutSessionId'] = session.id;
      }

      await this.firestore.collection('users').doc(userId).set(subscriptionData, { merge: true });
      console.info(`Suscripción activada en Firestore para el usuario ${userId}.`);
      return true;
    } catch (error: unknown) {
      console.error('No se pudo procesar el webhook de Stripe:', error);
      return false;
    }
  }
}
