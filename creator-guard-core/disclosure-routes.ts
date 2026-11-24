import { Router } from 'express';
import { assessLegalDisclosure } from './disclosures';
import { extractHttpLinks } from './video-platform';

type AuthenticatedUser = { uid: string };
type VerifyIdToken = (token: string) => Promise<AuthenticatedUser>;

export function createDisclosureRouter(verifyIdToken: VerifyIdToken): Router {
  const router = Router();

  router.post('/analyze', async (req, res) => {
    const bearerToken = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearerToken) {
      res.status(401).json({ error: 'Inicia sesión para analizar el cumplimiento legal.' });
      return;
    }

    try {
      await verifyIdToken(bearerToken);
    } catch (error: unknown) {
      console.warn('Se rechazó un análisis legal con un token inválido:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'El cuerpo de la solicitud debe ser un objeto JSON.' });
      return;
    }

    const description = (body as Record<string, unknown>)['description'];
    if (typeof description !== 'string' || !description.trim() || description.length > 10_000) {
      res.status(400).json({ error: 'La descripción debe tener entre 1 y 10 000 caracteres.' });
      return;
    }

    const assessment = assessLegalDisclosure(description, extractHttpLinks(description));
    res.status(200).json(assessment);
  });

  return router;
}
