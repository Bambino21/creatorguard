import { Router } from 'express';
import { StripePaymentService } from './services/stripe-payment-service';

type AuthenticatedUser = { uid: string };
type VerifyIdToken = (token: string) => Promise<AuthenticatedUser>;
type CreateCheckoutSession = (userId: string, priceId: string) => Promise<{ url: string } | null>;

export function createStripeRouter(
  verifyIdToken: VerifyIdToken,
  createCheckoutSession: CreateCheckoutSession = StripePaymentService.createCheckoutSession.bind(
    StripePaymentService,
  ),
): Router {
  const router = Router();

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
    const configuredPriceId = process.env.STRIPE_PRICE_ID;
    const priceId =
      typeof suppliedPriceId === 'string' && suppliedPriceId.trim()
        ? suppliedPriceId.trim()
        : configuredPriceId?.trim();

    if (typeof requestedUserId !== 'string' || requestedUserId.trim() !== authenticatedUser.uid) {
      res
        .status(403)
        .json({ error: 'El usuario solicitado no coincide con la sesión autenticada.' });
      return;
    }
    if (!priceId) {
      res.status(400).json({ error: 'Se requiere priceId o configurar STRIPE_PRICE_ID.' });
      return;
    }

    try {
      const session = await createCheckoutSession(authenticatedUser.uid, priceId);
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
      console.error('Error al generar la sesión de pago:', error);
      res.status(500).json({ error: 'Error al generar la sesión de pago' });
    }
  });

  return router;
}
