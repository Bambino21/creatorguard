import { applicationDefault, cert, type Credential, type ServiceAccount } from 'firebase-admin/app';
import { existsSync } from 'node:fs';
import path from 'node:path';

function getStringField(
  account: Record<string, unknown>,
  snakeCase: string,
  camelCase: string,
): string | undefined {
  const value = account[snakeCase] ?? account[camelCase];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function parseFirebaseServiceAccountJson(value: string): ServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error: unknown) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must contain valid JSON.', { cause: error });
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must be a JSON object.');
  }

  const account = parsed as Record<string, unknown>;
  const projectId = getStringField(account, 'project_id', 'projectId');
  const clientEmail = getStringField(account, 'client_email', 'clientEmail');
  const privateKey = getStringField(account, 'private_key', 'privateKey');
  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON must include project_id, client_email, and private_key.',
    );
  }

  return { projectId, clientEmail, privateKey };
}

export interface FirebaseAdminConfiguration {
  credential: Credential;
  projectId: string;
}

export function getFirebaseAdminConfiguration(
  fallbackProjectId = 'creatorguard-2f508',
): FirebaseAdminConfiguration {
  const projectId = process.env.FIREBASE_PROJECT_ID || fallbackProjectId;
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (serviceAccountJson?.trim()) {
    const serviceAccount = parseFirebaseServiceAccountJson(serviceAccountJson);
    return {
      credential: cert(serviceAccount),
      projectId: process.env.FIREBASE_PROJECT_ID || serviceAccount.projectId || fallbackProjectId,
    };
  }

  const serviceAccountPath =
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ??
    path.resolve(process.cwd(), 'creatorguard-2f508-firebase-adminsdk-fbsvc-51bdaa5fa7.json');
  return {
    credential: existsSync(serviceAccountPath) ? cert(serviceAccountPath) : applicationDefault(),
    projectId,
  };
}
