import { Router } from 'express';
import { getECommerceStore } from './store-scrapers';
import { validatePublicHttpUrl } from './url-validation';
import { getVideoPlatform, type VideoPlatform } from './video-platform';

type AuthenticatedUser = { uid: string };
type VerifyIdToken = (token: string) => Promise<AuthenticatedUser>;
type LoadUserProfile = (userId: string) => Promise<Record<string, unknown> | null>;

interface ProcessedRequest {
  id: string;
  status: string;
  mensajeError?: string;
  resultadoSemaforo?: string;
  mensajeSemaforo?: string;
  precioReal?: number | null;
}

interface PriceRequest {
  url: string;
  expectedPrice: number;
  store: string;
}

type ProcessAuditRequest = (input: {
  userId: string;
  url: string;
  platform: VideoPlatform;
}) => Promise<ProcessedRequest>;
type ProcessPriceRequest = (input: PriceRequest & { userId: string }) => Promise<ProcessedRequest>;
type ValidateUrl = (url: string) => Promise<URL>;
type DeletePriceRequest = (userId: string, requestId: string) => Promise<'deleted' | 'forbidden'>;

const STORE_OPTIONS = new Set([
  'Amazon',
  'MercadoLibre',
  'Walmart',
  'Liverpool',
  'AliExpress',
  'Otro',
]);

async function getAuthenticatedUser(
  authorization: string | undefined,
  verifyIdToken: VerifyIdToken,
): Promise<AuthenticatedUser | null> {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;
  return verifyIdToken(token);
}

export function createImmediateProcessingRouter(
  verifyIdToken: VerifyIdToken,
  loadUserProfile: LoadUserProfile,
  processAuditRequest: ProcessAuditRequest,
  processPriceRequest: ProcessPriceRequest,
  validateUrl: ValidateUrl = validatePublicHttpUrl,
  deletePriceRequest?: DeletePriceRequest,
): Router {
  const router = Router();

  router.delete('/price-watchdog/:id', async (req, res) => {
    let user: AuthenticatedUser;
    try {
      const authenticated = await getAuthenticatedUser(req.get('authorization'), verifyIdToken);
      if (!authenticated) {
        res.status(401).json({ error: 'Inicia sesión antes de eliminar un monitoreo.' });
        return;
      }
      user = authenticated;
    } catch (error: unknown) {
      console.warn('Se rechazó una eliminación de precio con un token inválido:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    const requestId = req.params['id'];
    if (!deletePriceRequest || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) {
      res.status(400).json({ error: 'El identificador del monitoreo no es válido.' });
      return;
    }

    try {
      const outcome = await deletePriceRequest(user.uid, requestId);
      if (outcome === 'forbidden') {
        res.status(403).json({ error: 'Este monitoreo no te pertenece.' });
        return;
      }
      res.status(200).json({ id: requestId, deleted: true });
    } catch (error: unknown) {
      console.error(`No se pudo eliminar el monitoreo ${requestId} de ${user.uid}:`, error);
      res.status(500).json({ error: 'No se pudo eliminar el monitoreo.' });
    }
  });

  router.post('/audit', async (req, res) => {
    let user: AuthenticatedUser;
    try {
      const authenticated = await getAuthenticatedUser(req.get('authorization'), verifyIdToken);
      if (!authenticated) {
        res.status(401).json({ error: 'Inicia sesión antes de auditar un video.' });
        return;
      }
      user = authenticated;
    } catch (error: unknown) {
      console.warn('Se rechazó una auditoría inmediata con un token inválido:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'El cuerpo de la solicitud debe ser un objeto JSON.' });
      return;
    }
    const requestBody = body as Record<string, unknown>;
    const url = typeof requestBody['url'] === 'string' ? requestBody['url'].trim() : '';
    const requestedPlatform = requestBody['platform'];
    if (!url || typeof requestedPlatform !== 'string') {
      res.status(400).json({ error: 'Se requieren una URL y una plataforma de video.' });
      return;
    }

    try {
      await validateUrl(url);
    } catch {
      res.status(400).json({ error: 'La URL del video no es válida o no es accesible de forma segura.' });
      return;
    }
    const platform = getVideoPlatform(url);
    if (!platform || platform !== requestedPlatform.toLowerCase()) {
      res.status(400).json({ error: 'La URL no corresponde a una plataforma de video admitida.' });
      return;
    }

    try {
      const result = await processAuditRequest({ userId: user.uid, url, platform });
      if (result.status === 'ERROR') {
        res.status(502).json({
          ...result,
          error: result.mensajeError ?? 'No se pudo completar la auditoría.',
        });
        return;
      }
      res.status(200).json(result);
    } catch (error: unknown) {
      console.error(`Falló el procesamiento inmediato de auditoría para ${user.uid}:`, error);
      res.status(500).json({ error: 'No se pudo completar la auditoría en este momento.' });
    }
  });

  router.post('/price-watchdog', async (req, res) => {
    let user: AuthenticatedUser;
    try {
      const authenticated = await getAuthenticatedUser(req.get('authorization'), verifyIdToken);
      if (!authenticated) {
        res.status(401).json({ error: 'Inicia sesión antes de vigilar un precio.' });
        return;
      }
      user = authenticated;
    } catch (error: unknown) {
      console.warn('Se rechazó una solicitud inmediata de precio con un token inválido:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    let profile: Record<string, unknown> | null;
    try {
      profile = await loadUserProfile(user.uid);
    } catch (error: unknown) {
      console.error(`No se pudo consultar Premium para ${user.uid}:`, error);
      res.status(503).json({ error: 'No se pudo verificar la suscripción. Inténtalo de nuevo.' });
      return;
    }
    if (profile?.['isPremium'] !== true) {
      res.status(403).json({ error: 'Se requiere una suscripción Premium activa.' });
      return;
    }

    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'El cuerpo de la solicitud debe ser un objeto JSON.' });
      return;
    }
    const requestBody = body as Record<string, unknown>;
    const url = typeof requestBody['url'] === 'string' ? requestBody['url'].trim() : '';
    const expectedPrice = requestBody['expectedPrice'];
    const store = requestBody['store'];
    if (
      !url ||
      typeof expectedPrice !== 'number' ||
      !Number.isFinite(expectedPrice) ||
      expectedPrice <= 0 ||
      typeof store !== 'string' ||
      !STORE_OPTIONS.has(store)
    ) {
      res.status(400).json({ error: 'Ingresa una URL, precio mayor que cero y una tienda válida.' });
      return;
    }

    try {
      await validateUrl(url);
    } catch {
      res.status(400).json({ error: 'La URL del producto no es válida o no es accesible de forma segura.' });
      return;
    }
    if (getECommerceStore(url) === 'unknown' && store !== 'Otro') {
      res.status(400).json({ error: 'La tienda seleccionada no coincide con la URL del producto.' });
      return;
    }
    if (getECommerceStore(url) !== 'unknown' && store === 'Otro') {
      res.status(400).json({ error: 'Selecciona la tienda correspondiente a la URL del producto.' });
      return;
    }

    try {
      const result = await processPriceRequest({ userId: user.uid, url, expectedPrice, store });
      res.status(200).json(result);
    } catch (error: unknown) {
      console.error(`Falló el primer escaneo de precio para ${user.uid}:`, error);
      res.status(500).json({ error: 'No se pudo completar el primer escaneo de precio.' });
    }
  });

  return router;
}
