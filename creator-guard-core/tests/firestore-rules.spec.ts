import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rules = readFileSync(path.resolve(process.cwd(), '../firestore.rules'), 'utf8');

describe('Firestore client state protection rules', () => {
  it('protects every server-managed state and premium field from client updates', () => {
    const protectedFields = [
      'isPremium',
      'subscriptionStatus',
      'estado',
      'resultadoLegal',
      'enlacesRotos',
      'enlacesAgotados',
      'precioReal',
      'historialPrecios',
      'enlaceSigueActivo',
      'ultimaRevisionContrato',
    ];

    for (const field of protectedFields) {
      expect(rules).toContain(`'${field}'`);
    }
    expect(rules).toContain('request.resource.data.diff(resource.data).affectedKeys().hasAny');
    expect(rules).toContain('requestStatusIsUnchanged()');
  });

  it('allows only initial pending requests and forbids client monitor and scan-result updates', () => {
    expect(rules).toMatch(
      /match \/monitores\/\{monitorId\}[\s\S]*?request\.resource\.data\.status == 'PENDIENTE'[\s\S]*?allow update: if false;/,
    );
    expect(rules).toMatch(
      /match \/solicitudes_precios\/\{requestId\}[\s\S]*?request\.resource\.data\.status == 'pendiente'/,
    );
    expect(rules).toMatch(
      /match \/scans_history\/\{scanId\}[\s\S]*?allow create, update, delete: if false;/,
    );
    expect(rules).toMatch(
      /match \/users\/\{userId\}[\s\S]*?allow write: if false;/,
    );
  });

  it('requires an authenticated owner with a Premium user profile for price-monitor writes', () => {
    expect(rules).toMatch(
      /function hasPremiumAccess\(\)[\s\S]*?exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(request\.auth\.uid\)\)[\s\S]*?get\(\/databases\/\$\(database\)\/documents\/users\/\$\(request\.auth\.uid\)\)\.data\.isPremium == true/,
    );
    expect(rules).toMatch(
      /match \/solicitudes_precios\/\{requestId\}[\s\S]*?allow create: if ownsNewUserDocument\(\) &&\s*hasPremiumAccess\(\)/,
    );
    expect(rules).toMatch(
      /match \/solicitudes_precios\/\{requestId\}[\s\S]*?allow update: if ownsUserDocument\(\) &&\s*ownsNewUserDocument\(\) &&\s*hasPremiumAccess\(\)/,
    );
  });

  it('lets the owner mark an expired contract as completed without changing managed fields', () => {
    expect(rules).toMatch(/match \/contracts\/\{contractId\}\s*\{\s*allow read: if ownsUserDocument\(\);\s*allow create: if false;/);
    expect(rules).toMatch(
      /match \/contracts\/\{contractId\}[\s\S]*?allow update: if ownsUserDocument\(\) &&\s*ownsNewUserDocument\(\) &&\s*changesNoServerManagedFields\(\)[\s\S]*?resource\.data\.status in \['active', 'pending', 'expired'\][\s\S]*?request\.resource\.data\.status == 'completed'/,
    );
  });

  it('only allows a matching owner alert alongside a new expired contract', () => {
    expect(rules).toMatch(/match \/alertas\/\{alertId\}[\s\S]*?allow create: if ownsNewUserDocument\(\)/);
    expect(rules).toContain('request.resource.data.contractId == alertId');
    expect(rules).toContain('request.resource.data.tipo == \'contract_expiration\'');
    expect(rules).toContain('request.resource.data.createdAt == request.time');
    expect(rules).toContain('!exists(/databases/$(database)/documents/contracts/$(alertId))');
    expect(rules).toContain('existsAfter(/databases/$(database)/documents/contracts/$(alertId))');
    expect(rules).toContain('getAfter(/databases/$(database)/documents/contracts/$(alertId)).data.userId == request.auth.uid');
    expect(rules).toContain('getAfter(/databases/$(database)/documents/contracts/$(alertId)).data.endDate < request.time');
  });

  it('keeps new monitored sources and contracts server-managed, with owner-only reads', () => {
    for (const collection of ['monitored_sources', 'contracts']) {
      expect(rules).toMatch(new RegExp(
        `match /${collection}/\\{[^}]+\\}\\s*\\{\\s*` +
        'allow read: if isSignedIn\\(\\) && request\\.auth\\.uid == userId;\\s*' +
        'allow write: if false;',
      ));
    }
  });

  it('limits new alert reads, deletion and read-state updates to their owner', () => {
    expect(rules).toMatch(
      /match \/alerts\/\{alertId\}\s*\{\s*allow read, delete: if isSignedIn\(\) && request\.auth\.uid == userId;/,
    );
    expect(rules).toMatch(
      /match \/alerts\/\{alertId\}[\s\S]*?affectedKeys\(\)\.hasOnly\(\['leida'\]\)[\s\S]*?request\.resource\.data\.leida is bool;[\s\S]*?allow create: if false;/,
    );
  });
});
