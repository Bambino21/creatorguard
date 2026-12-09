import dotenv from 'dotenv';

dotenv.config();

import express from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { StripePaymentService } from './services/stripe-payment-service';
import { creatorGuardCors } from './cors-middleware';
import { getFirebaseAdminConfiguration } from './firebase-admin-config';
import { createDisclosureRouter } from './disclosure-routes';
import { createImmediateProcessingRouter } from './immediate-processing-routes';
import { createPdfReportRouter } from './pdf-report-routes';
import { createStripeRouter, createStripeWebhookRouter } from './stripe-routes';
import { processAuditImmediately, processPriceImmediately, processQueuedContractReview } from './auditor';
import { queueContractReview } from './brand-deal-tracker';
import { createContractReviewRouter } from './contract-review-routes';

const adminApp =
  getApps().find((app) => app.name === 'creatorGuardApi') ??
  initializeApp(getFirebaseAdminConfiguration(), 'creatorGuardApi');
const adminAuth = getAuth(adminApp);
const firestore = getFirestore(adminApp);
StripePaymentService.configureFirestore(firestore);

const app = express();
app.disable('x-powered-by');
app.use(creatorGuardCors);
app.use(
  ['/api/stripe/webhook', '/webhook'],
  express.raw({ type: 'application/json', limit: '1mb' }),
);
app.use(express.json({ limit: '32kb' }));
app.use(
  '/api/stripe',
  createStripeRouter(async (token) => {
    const decodedToken = await adminAuth.verifyIdToken(token);
    return { uid: decodedToken.uid };
  }),
);
app.use('/webhook', createStripeWebhookRouter());
app.use(
  '/api/disclosures',
  createDisclosureRouter(async (token) => {
    const decodedToken = await adminAuth.verifyIdToken(token);
    return { uid: decodedToken.uid };
  }),
);
app.use('/api/contracts', createContractReviewRouter(
  async (token) => ({ uid: (await adminAuth.verifyIdToken(token)).uid }),
  (contractId, userId) => queueContractReview(firestore, contractId, userId, true),
  processQueuedContractReview,
));
app.use(
  '/api',
  createImmediateProcessingRouter(
    async (token) => {
      const decodedToken = await adminAuth.verifyIdToken(token);
      return { uid: decodedToken.uid };
    },
    async (userId) => {
      const profile = await firestore.collection('users').doc(userId).get();
      return profile.exists ? profile.data() ?? null : null;
    },
    processAuditImmediately,
    processPriceImmediately,
    undefined,
    async (userId, requestId) => {
      const ref = firestore.collection('solicitudes_precios').doc(requestId);
      const snapshot = await ref.get();
      if (!snapshot.exists) return 'deleted';
      if (snapshot.data()?.['userId'] !== userId) return 'forbidden';
      await ref.delete();
      return 'deleted';
    },
  ),
);
app.use(
  '/api/reports/pdf',
  createPdfReportRouter(
    async (token) => {
      const decodedToken = await adminAuth.verifyIdToken(token);
      return { uid: decodedToken.uid };
    },
    async (userId) => {
      const profile = await firestore.collection('users').doc(userId).get();
      return profile.exists ? profile.data() ?? null : null;
    },
    async (userId) => {
      const [scans, alerts, contracts] = await Promise.all([
        firestore.collection('scans_history').where('userId', '==', userId).get(),
        firestore.collection('alertas').where('userId', '==', userId).get(),
        firestore.collection('contracts').where('userId', '==', userId).get(),
      ]);
      return {
        scans: scans.docs.map((scan) => scan.data()),
        brandDealAlerts: alerts.docs.map((alert) => alert.data()),
        contracts: contracts.docs.map((contract) => contract.data()),
      };
    },
  ),
);

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT debe ser un entero entre 1 y 65535.');
}

app.listen(port, () => {
  console.info(`CreatorGuard API escuchando en el puerto ${port}.`);
});
