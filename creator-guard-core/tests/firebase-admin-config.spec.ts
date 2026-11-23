import { describe, expect, it } from 'vitest';
import { parseFirebaseServiceAccountJson } from '../firebase-admin-config';

describe('parseFirebaseServiceAccountJson', () => {
  it('parses the standard Firebase service-account JSON fields', () => {
    expect(
      parseFirebaseServiceAccountJson(
        JSON.stringify({
          type: 'service_account',
          project_id: 'creatorguard-2f508',
          client_email: 'firebase-admin@example.iam.gserviceaccount.com',
          private_key: 'test-private-key',
        }),
      ),
    ).toEqual({
      projectId: 'creatorguard-2f508',
      clientEmail: 'firebase-admin@example.iam.gserviceaccount.com',
      privateKey: 'test-private-key',
    });
  });

  it('accepts Firebase Admin camel-case service-account fields', () => {
    expect(
      parseFirebaseServiceAccountJson(
        JSON.stringify({
          projectId: 'creatorguard-2f508',
          clientEmail: 'firebase-admin@example.iam.gserviceaccount.com',
          privateKey: 'test-private-key',
        }),
      ),
    ).toEqual({
      projectId: 'creatorguard-2f508',
      clientEmail: 'firebase-admin@example.iam.gserviceaccount.com',
      privateKey: 'test-private-key',
    });
  });

  it('rejects invalid JSON and missing credential fields', () => {
    expect(() => parseFirebaseServiceAccountJson('{')).toThrow(
      'FIREBASE_SERVICE_ACCOUNT_JSON must contain valid JSON.',
    );
    expect(() => parseFirebaseServiceAccountJson('[]')).toThrow(
      'FIREBASE_SERVICE_ACCOUNT_JSON must be a JSON object.',
    );
    expect(() => parseFirebaseServiceAccountJson('{"project_id":"creatorguard-2f508"}')).toThrow(
      'FIREBASE_SERVICE_ACCOUNT_JSON must include project_id, client_email, and private_key.',
    );
  });
});
