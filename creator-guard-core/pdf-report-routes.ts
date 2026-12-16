import { Router } from 'express';
import { generateCreatorPDFReport } from './services/pdf-report-generator';

type AuthenticatedUser = { uid: string };
type VerifyIdToken = (token: string) => Promise<AuthenticatedUser>;
type LoadUserProfile = (userId: string) => Promise<Record<string, unknown> | null>;
interface CreatorReportData {
  scans: Record<string, unknown>[];
  brandDealAlerts: Record<string, unknown>[];
  contracts: Record<string, unknown>[];
}
type LoadCreatorReportData = (userId: string) => Promise<CreatorReportData>;

export function createPdfReportRouter(
  verifyIdToken: VerifyIdToken,
  loadUserProfile: LoadUserProfile,
  loadCreatorReportData: LoadCreatorReportData,
): Router {
  const router = Router();

  router.route('/').get(async (req, res) => {
    const bearerToken = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearerToken) {
      res.status(401).json({ error: 'Se requiere autenticación para descargar el reporte.' });
      return;
    }

    let authenticatedUser: AuthenticatedUser;
    try {
      authenticatedUser = await verifyIdToken(bearerToken);
    } catch (error: unknown) {
      console.warn('Se rechazó una solicitud de reporte con un token inválido:', error);
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    try {
      const profile = await loadUserProfile(authenticatedUser.uid);
      if (profile?.['isPremium'] !== true) {
        res.status(403).json({ error: 'Se requiere una suscripción Premium activa.' });
        return;
      }

      const { scans, brandDealAlerts, contracts } = await loadCreatorReportData(
        authenticatedUser.uid,
      );
      const report = await generateCreatorPDFReport(
        authenticatedUser.uid,
        scans,
        brandDealAlerts,
        contracts,
      );
      if (!report) {
        throw new Error('El generador no pudo crear el reporte PDF.');
      }

      res
        .status(200)
        .set({
          'Cache-Control': 'no-store',
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="Vidoo-Reporte.pdf"',
        })
        .send(report);
    } catch (error: unknown) {
      console.error(`No se pudo generar el reporte PDF para ${authenticatedUser.uid}:`, error);
      res.status(500).json({ error: 'No se pudo generar el reporte PDF.' });
    }
  });

  router.route('/').post(async (req, res) => {
    const bearerToken = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearerToken) {
      res.status(401).json({ error: 'Se requiere autenticación para descargar el reporte.' });
      return;
    }

    let authenticatedUser: AuthenticatedUser;
    try {
      authenticatedUser = await verifyIdToken(bearerToken);
    } catch (error: unknown) {
      res.status(401).json({ error: 'La sesión de usuario no es válida.' });
      return;
    }

    const body = req.body && typeof req.body === 'object'
      ? req.body as Record<string, unknown>
      : {};
    const videos = Array.isArray(body['videos'])
      ? body['videos'].filter((video): video is Record<string, unknown> =>
          video !== null && typeof video === 'object')
      : [];

    try {
      const profile = await loadUserProfile(authenticatedUser.uid);
      if (profile?.['isPremium'] !== true) {
        res.status(403).json({ error: 'Se requiere una suscripción Premium activa.' });
        return;
      }
      const { scans, brandDealAlerts, contracts } = await loadCreatorReportData(authenticatedUser.uid);
      const report = await generateCreatorPDFReport(
        authenticatedUser.uid,
        scans,
        brandDealAlerts,
        contracts,
        videos,
      );
      if (!report) throw new Error('El generador no pudo crear el reporte PDF.');

      res.status(200).set({
        'Cache-Control': 'no-store',
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="Reporte-Vidoo.pdf"',
      }).send(report);
    } catch (error: unknown) {
      console.error(`No se pudo generar el reporte PDF acumulado para ${authenticatedUser.uid}:`, error);
      res.status(500).json({ error: 'No se pudo generar el reporte PDF acumulado.' });
    }
  });

  return router;
}
