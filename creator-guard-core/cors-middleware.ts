import type { RequestHandler } from 'express';

const DEFAULT_CORS_ORIGINS = [
  'https://creatorguard-2f508.web.app',
  'https://creatorguard-2f508.firebaseapp.com',
  'https://vidoo-mx.web.app',
  'https://vidoo-mx.firebaseapp.com',
  'http://localhost:4201',
];

export const VidooCors: RequestHandler = (req, res, next) => {
  const configuredOrigins = (process.env.CORS_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowedOrigins = new Set([...DEFAULT_CORS_ORIGINS, ...configuredOrigins]);
  const requestOrigin = req.get('origin');

  res.vary('Origin');
  if (requestOrigin && allowedOrigins.has(requestOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Stripe-Signature',
    );
    res.setHeader('Access-Control-Max-Age', '600');
  }

  if (req.method === 'OPTIONS') {
    res.sendStatus(requestOrigin && allowedOrigins.has(requestOrigin) ? 204 : 403);
    return;
  }

  next();
};
