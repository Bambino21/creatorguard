import { Router } from 'express';
import {
  sanitizeStripeErrorMessage,
  StripePaymentService,
} from './services/stripe-payment-service';

type AuthenticatedUser = { uid: string };
type VerifyIdToken = (token: string) => Promise<AuthenticatedUser>;
type CreateCheckoutSession = (
  userId: string,
  priceId: string,
  origin?: string,
  plan?: 'creator' | 'pro',
) => Promise<{ url: string } | null>;
type HandleWebhookEvent = (payload: unknown, signature: string) => Promise<boolean>;

export function createStripeWebhookRouter(
  handleWebhookEvent: HandleWebhookEvent = StripePaymentService.handleWebhookEvent.bind(
    StripePaymentService,
  ),
): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const signature = req.get('stripe-signature');
    if (!signature || !Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: 'Se requiere una firma y el cuerpo original del webhook.' });
      return;
    }

    const accepted = await handleWebhookEvent(req.body, signature);
    if (!accepted) {
      res.status(400).json({ error: 'No se pudo validar o procesar el webhook de Stripe.' });
      return;
    }

    res.status(200).json({ received: true });
  });

  return router;
}

export function createStripeRouter(
  verifyIdToken: VerifyIdToken,
  createCheckoutSession: CreateCheckoutSession = StripePaymentService.createCheckoutSession.bind(
    StripePaymentService,
  ),
  handleWebhookEvent: HandleWebhookEvent = StripePaymentService.handleWebhookEvent.bind(
    StripePaymentService,
  ),
): Router {
  const router = Router();
  router.use('/webhook', createStripeWebhookRouter(handleWebhookEvent));

  router.post('/create-checkout-session', async (req, res) => {
    const authorization = req.get('authorization');
    const bearerToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearerToken) {
      res.status(401).json({ error: 'Se requiere autenticación para iniciar el pago.' });
      return;
    }

    let authenticatedUser: AuthenticatedUser;
    try {
      authenticatedUser = await verifyIdToken(bearerToken);
    } catch (error: unknown) {
      console.warn('Se rechazó una solicitud de Checkout con un token inválido:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'El cuerpo de la solicitud debe ser un objeto JSON.' });
      return;
    }

    const requestBody = body as Record<string, unknown>;
    const requestedUserId = requestBody['userId'];
    const suppliedPriceId = requestBody['priceId'];
    const requestedPlan = requestBody['plan'];
    if (requestedPlan !== undefined && requestedPlan !== 'creator' && requestedPlan !== 'pro') {
      res.status(400).json({ error: 'Selecciona un plan Creador o Pro válido.' });
      return;
    }
    const configuredPriceId = requestedPlan === 'pro'
      ? process.env.STRIPE_PRICE_ID_PRO?.trim()
      : process.env.STRIPE_PRICE_ID_CREATOR?.trim() || process.env.STRIPE_PRICE_ID?.trim();
    const priceId = configuredPriceId;

    if (requestedUserId !== undefined &&
        (typeof requestedUserId !== 'string' || requestedUserId.trim() !== authenticatedUser.uid)) {
      res
        .status(403)
        .json({ error: 'El usuario solicitado no coincide con la sesión autenticada.' });
      return;
    }
    if (
      suppliedPriceId !== undefined &&
      (typeof suppliedPriceId !== 'string' || suppliedPriceId.trim() !== configuredPriceId)
    ) {
      res.status(400).json({ error: 'El priceId de Checkout no coincide con el plan configurado.' });
      return;
    }
    if (!priceId) {
      res.status(400).json({
        error: requestedPlan === 'pro'
          ? 'Se requiere configurar STRIPE_PRICE_ID_PRO en el servidor.'
          : 'Se requiere configurar STRIPE_PRICE_ID_CREATOR o STRIPE_PRICE_ID en el servidor.',
      });
      return;
    }

    try {
      const requestOrigin = req.get('origin');
      const session = requestedPlan
        ? await createCheckoutSession(authenticatedUser.uid, priceId, requestOrigin, requestedPlan)
        : requestOrigin
          ? await createCheckoutSession(authenticatedUser.uid, priceId, requestOrigin)
          : await createCheckoutSession(authenticatedUser.uid, priceId);
      if (!session?.url) {
        throw new Error('Stripe no devolvió una URL de Checkout.');
      }

      const checkoutUrl = new URL(session.url);
      const isStripeCheckout =
        checkoutUrl.protocol === 'https:' && checkoutUrl.hostname === 'checkout.stripe.com';
      const isLocalSimulation =
        process.env.NODE_ENV !== 'production' &&
        checkoutUrl.protocol === 'http:' &&
        checkoutUrl.hostname === 'localhost';
      if (!isStripeCheckout && !isLocalSimulation) {
        throw new Error('Stripe devolvió un dominio de Checkout no permitido.');
      }

      res.status(200).json({ url: checkoutUrl.toString() });
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error
          ? sanitizeStripeErrorMessage(error.message)
          : 'Unknown error while creating Stripe Checkout.';
      console.error('Error al generar la sesión de pago:', errorMessage);
      res.status(500).json({ error: errorMessage });
    }
  });

  return router;
}
