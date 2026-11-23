import dotenv from 'dotenv';

dotenv.config();

import express from 'express';
import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { StripePaymentService } from './services/stripe-payment-service';
import { creatorGuardCors } from './cors-middleware';
import { createPdfReportRouter } from './pdf-report-routes';
import { createStripeRouter, createStripeWebhookRouter } from './stripe-routes';

const serviceAccountPath =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ??
  path.resolve(process.cwd(), 'creatorguard-2f508-firebase-adminsdk-fbsvc-51bdaa5fa7.json');
const adminApp =
  getApps().find((app) => app.name === 'creatorGuardApi') ??
  initializeApp(
    {
      credential: existsSync(serviceAccountPath)
        ? cert(require(serviceAccountPath))
        : applicationDefault(),
      ...(process.env.FIREBASE_PROJECT_ID ? { projectId: process.env.FIREBASE_PROJECT_ID } : {}),
    },
    'creatorGuardApi',
  );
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
  '/api/reports/pdf',
  createPdfReportRouter(
    async (token) => {
      const decodedToken = await adminAuth.verifyIdToken(token);
      return { uid: decodedToken.uid };
    },
    async (userId) => {
      const scans = await firestore.collection('scans_history').where('userId', '==', userId).get();
      return scans.docs.map((scan) => scan.data());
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
