import { Router } from 'express';

export function createContractReviewRouter(
  verifyIdToken: (token: string) => Promise<{ uid: string }>,
  queue: (contractId: string, userId: string) => Promise<{ monitorId: string; queued: boolean } | null>,
  process: (monitorId: string, userId: string) => Promise<void>,
): Router {
  const router = Router();
  router.post('/:id/review', async (req, res) => {
    const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) {
      res.status(401).json({ error: 'Inicia sesión antes de revisar el contrato.' });
      return;
    }
    let user: { uid: string };
    try {
      user = await verifyIdToken(token);
    } catch (error: unknown) {
      console.warn('Se rechazó un token inválido para revisar un contrato:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }
    const id = req.params['id'];
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'El identificador del contrato no es válido.' });
      return;
    }
    try {
      const result = await queue(id, user.uid);
      if (!result) {
        res.status(404).json({ error: 'No se encontró un contrato activo con video para esta cuenta.' });
        return;
      }
      if (result.queued) {
        void process(result.monitorId, user.uid).catch((error: unknown) => {
          console.error(`No se pudo iniciar la revisión ${result.monitorId}:`, error);
        });
      }
      res.status(202).json(result);
    } catch (error: unknown) {
      console.error(`No se pudo programar la revisión del contrato ${id}:`, error);
      res.status(500).json({ error: 'No se pudo programar la revisión del contrato.' });
    }
  });
  return router;
}
