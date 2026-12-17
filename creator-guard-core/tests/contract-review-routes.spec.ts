import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { createContractReviewRouter } from '../contract-review-routes';

const mocks = vi.hoisted(() => ({
  db: undefined as unknown,
  verify: vi.fn(),
  getUser: vi.fn(),
  page: vi.fn(),
  email: vi.fn(),
}));

vi.mock('firebase-admin/app', async (original) => ({
  ...(await original<typeof import('firebase-admin/app')>()),
  getApps: () => [{ name: 'VidooApi' }],
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: mocks.verify, getUser: mocks.getUser }),
}));
vi.mock('firebase-admin/firestore', async (original) => ({
  ...(await original<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => mocks.db,
}));
vi.mock('../safe-http', () => ({ fetchPublicPage: mocks.page }));
vi.mock('../services/email-notification-service', () => ({ sendNotificationEmail: mocks.email }));
vi.mock('../auditor', () => ({
  processAuditImmediately: vi.fn(), processPriceImmediately: vi.fn(), processQueuedContractReview: vi.fn(),
}));

describe('contract review endpoint', () => {
  it('requires authentication, binds reviews to the owner, and starts processing once', async () => {
    const queue = vi.fn().mockResolvedValue({ monitorId: 'm1', queued: true });
    const process = vi.fn().mockResolvedValue(undefined);
    const app = express();
    app.use('/api/contracts', createContractReviewRouter(
      async (token) => {
        if (token !== 'valid') throw new Error('Invalid token');
        return { uid: 'user-1' };
      },
      queue,
      process,
    ));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/contracts/c1/review`;
      expect((await fetch(base, { method: 'POST' })).status).toBe(401);
      expect(queue).not.toHaveBeenCalled();
      expect((await fetch(base, { method: 'POST', headers: { Authorization: 'Bearer valid' } })).status).toBe(202);
      expect(queue).toHaveBeenCalledWith('c1', 'user-1');
      expect(process).toHaveBeenCalledWith('m1', 'user-1');
      queue.mockResolvedValueOnce(null);
      expect((await fetch(base, { method: 'POST', headers: { Authorization: 'Bearer valid' } })).status).toBe(404);
      queue.mockResolvedValueOnce({ monitorId: 'm1', queued: false });
      expect((await fetch(base, { method: 'POST', headers: { Authorization: 'Bearer valid' } })).status).toBe(202);
      expect(process).toHaveBeenCalledOnce();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  type TestRecord = Record<string, unknown>;

  class FakeDb {
    records = new Map<string, TestRecord>();
    nextId = 0;

    doc(path: string) {
      const db = this;
      return {
        path,
        id: path.split('/').at(-1)!,
        collection(name: string) { return db.collection(`${path}/${name}`); },
        async get() { return db.snapshot(path); },
        async update(data: TestRecord) { db.records.set(path, { ...db.records.get(path), ...data }); },
        async delete() { db.records.delete(path); },
      };
    }

    snapshot(path: string) {
      const data = this.records.get(path);
      return {
        exists: Boolean(data), id: path.split('/').at(-1)!, ref: this.doc(path),
        updateTime: Timestamp.fromMillis(1000),
        data: () => data,
        get: (field: string) => data?.[field],
      };
    }

    collection(path: string) {
      const db = this;
      return {
        doc(id?: string) { return db.doc(`${path}/${id ?? `generated-${++db.nextId}`}`); },
        async listDocuments() {
          return [...db.records.keys()]
            .filter((key) => key.startsWith(`${path}/`) && key.split('/').length === path.split('/').length + 1)
            .map((key) => db.doc(key));
        },
        async get() {
          const docs = [...db.records.keys()].filter((key) =>
            key.startsWith(`${path}/`) && key.split('/').length === path.split('/').length + 1)
            .map((key) => db.snapshot(key));
          return { docs, size: docs.length };
        },
        where(field: string, _op: string, value: unknown) {
          return { async get() {
            const docs = [...db.records.keys()].filter((key) =>
              key.startsWith(`${path}/`) && key.split('/').length === path.split('/').length + 1 &&
              db.records.get(key)?.[field] === value).map((key) => db.snapshot(key));
            return { docs, size: docs.length };
          } };
        },
      };
    }

    batch() {
      const db = this;
      const deletes: Array<{ path: string }> = [];
      return {
        delete(ref: { path: string }) { deletes.push(ref); return this; },
        async commit() { for (const ref of deletes) db.records.delete(ref.path); },
      };
    }

    collectionGroup(name: string) {
      const db = this;
      const query = {
        orderBy() { return query; },
        limit() { return query; },
        startAfter() { return query; },
        async get() {
          const docs = [...db.records.keys()].filter((path) => path.split('/').at(-2) === name)
            .map((path) => db.snapshot(path));
          return { docs, size: docs.length };
        },
      };
      return query;
    }

    async runTransaction<T>(work: (tx: {
      get: (ref: { get(): Promise<unknown> }) => Promise<unknown>;
      set: (ref: { path: string }, data: TestRecord) => void;
      create: (ref: { path: string }, data: TestRecord) => void;
      update: (ref: { path: string }, data: TestRecord) => void;
      delete: (ref: { path: string }) => void;
    }) => Promise<T>) {
      const db = this;
      return work({
        get: (ref) => ref.get(),
        set: (ref, data) => { db.records.set(ref.path, data); },
        create: (ref, data) => {
          if (db.records.has(ref.path)) throw new Error('Already exists');
          db.records.set(ref.path, data);
        },
        update: (ref, data) => { db.records.set(ref.path, { ...db.records.get(ref.path), ...data }); },
        delete: (ref) => { db.records.delete(ref.path); },
      });
    }
  }

  describe('main server audit and cron integration', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.clearAllMocks();
      vi.resetModules();
    });

    it('applies plan quotas to old and new contracts before atomically saving', async () => {
      const db = new FakeDb();
      mocks.db = db;
      mocks.verify.mockResolvedValue({ uid: 'u1', email: 'u@example.com', email_verified: true });
      const { app } = await import('../server');
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/contracts`;
      const contract = { brandName: 'Marca', amount: 100, startDate: '2000-01-01',
        endDate: '2000-01-02', videoUrl: 'https://youtu.be/abcdefghijk' };
      const post = (contracts: unknown[], bulk = false) => fetch(endpoint, {
        method: 'POST', headers: { Authorization: 'Bearer valid', 'Content-Type': 'application/json' },
        body: JSON.stringify({ contracts, bulk }),
      });
      try {
        db.records.set('contracts/old1', { userId: 'u1', status: 'active' });
        db.records.set('contracts/old2', { userId: 'u1', status: 'expired' });
        db.records.set('contracts/done', { userId: 'u1', status: 'completed' });
        expect((await post([contract, contract], true)).status).toBe(403);
        expect((await post([contract])).status).toBe(201);
        expect([...db.records.keys()].filter((key) => key.startsWith('alertas/'))).toHaveLength(1);
        expect((await post([contract])).status).toBe(403);
        db.records.set('users/u1', { subscriptionStatus: 'active', plan: 'creator' });
        expect((await post(Array(22).fill(contract), true)).status).toBe(201);
        expect((await post([contract])).status).toBe(403);
        db.records.set('users/u1', { subscriptionStatus: 'active', plan: 'pro' });
        expect((await post([contract, { ...contract, endDate: '2026-02-31' }], true)).status).toBe(400);
        expect((await post(Array(55).fill(contract), true)).status).toBe(201);
        expect((await post([contract])).status).toBe(403);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    });

    it('restricts contract proofs to paid owners and sends a PDF', async () => {
      const db = new FakeDb();
      mocks.db = db;
      mocks.verify.mockResolvedValue({ uid: 'u1', email: 'u@example.com', email_verified: true });
      const { app } = await import('../server');
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/contracts/c1/proof`;
      const get = () => fetch(base, { headers: { Authorization: 'Bearer valid' } });
      try {
        expect((await fetch(base)).status).toBe(401);
        expect((await get()).status).toBe(403);
        db.records.set('users/u1', { subscriptionStatus: 'active', plan: 'creator' });
        db.records.set('contracts/c1', {
          userId: 'other', brandName: 'Marca', startDate: Timestamp.now(), endDate: Timestamp.now(),
          videoUrl: 'https://youtu.be/abcdefghijk', status: 'active',
        });
        expect((await get()).status).toBe(404);
        db.records.set('contracts/c1', { ...db.records.get('contracts/c1'), userId: 'u1' });
        const response = await get();
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/pdf');
        expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    });

    it('authenticates, enforces quotas, persists sources, and runs idempotent reminders and weekly scans', async () => {
      const db = new FakeDb();
      mocks.db = db;
      mocks.verify.mockImplementation(async (token: string) => {
        if (token !== 'valid') throw new Error('invalid');
        return { uid: 'u1', email: 'u@example.com', email_verified: true };
      });
      mocks.getUser.mockResolvedValue({ email: 'u@example.com', emailVerified: true });
      mocks.email.mockResolvedValue('sent');
      let innerTubeUp = true;
      mocks.page.mockImplementation(async (url: string) => {
        let html = '';
        let status = 200;
        if (url.includes('youtubei/v1/player')) {
          if (innerTubeUp) html = JSON.stringify({ videoDetails: { title: 'T', shortDescription: 'Producto https://shop.example/item' } });
          else status = 403;
        }
        else if (url.includes('feeds/videos.xml')) html = '<yt:videoId>abcdefghijk</yt:videoId>';
        else if (url.includes('/channel/')) html = 'var ytInitialData = {"videoRenderer":{"videoId":"abcdefghijk"}};';
        else if (url.includes('youtube.com/watch')) html = 'var ytInitialPlayerResponse = {"videoDetails":{"shortDescription":"Producto https://shop.example/item"}};';
        else if (url.includes('bio.example')) html = '<a href="https://shop.example/item">Tienda</a>';
        else status = 404;
        return { status, headers: {}, body: Buffer.from(html), url };
      });
      vi.stubEnv('CRON_SECRET', 'a'.repeat(32));
      const { app } = await import('../server');
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${base}${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        });
      const auth = { Authorization: 'Bearer valid' };
      const video = 'https://www.youtube.com/watch?v=abcdefghijk';
      try {
        const deletedSocial = 'https://www.tiktok.com/@creator/video/123';
        const deletedResponse = await post('/api/audit/batch', { urls: [deletedSocial] }, auth);
        expect(deletedResponse.status).toBe(200);
        const deletedBody = await deletedResponse.json();
        expect(deletedBody.report.items[0]).toMatchObject({
          status: 'not_found',
          legalRisk: null,
          links: [],
        });
        db.records.set('users/u1/monitored_sources/manual-delete', {
          kind: 'channel',
          urls: ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'],
          automatic: false,
        });
        const deleted = await fetch(`${base}/api/sources/manual-delete`, {
          method: 'DELETE',
          headers: auth,
        });
        expect(deleted.status).toBe(200);
        expect(db.records.has('users/u1/monitored_sources/manual-delete')).toBe(false);

        expect((await post('/api/audit/batch', { urls: [video] })).status).toBe(401);
        expect((await post('/api/audit/batch', { urls: Array.from({ length: 4 }, (_, n) =>
          `https://www.youtube.com/watch?v=abcdefghij${n}`) }, auth)).status).toBe(403);
        expect((await post('/api/audit/batch', { urls: [video], automatic: true }, auth)).status).toBe(403);
        expect((await post('/api/audit/batch', { urls: [video] }, auth)).status).toBe(200);
        expect(mocks.page).toHaveBeenCalledWith(
          'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
          expect.objectContaining({
            method: 'POST',
            body: expect.stringContaining('"videoId":"abcdefghijk"'),
            headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
          }),
        );
        expect(mocks.page).toHaveBeenCalledWith(
          'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
          expect.objectContaining({ body: expect.stringContaining('WEB_EMBEDDED_PLAYER') }),
        );
        const innerTubeReport = db.records.get('users/u1/monitored_sources/manual-batch')!['report'] as { analyzed: number; items: { title?: string }[] };
        expect(innerTubeReport.analyzed).toBe(1);
        expect(innerTubeReport.items[0].title).toBe('T');
        innerTubeUp = false;
        expect((await post('/api/audit/batch', { urls: [video] }, auth)).status).toBe(200);
        expect((db.records.get('users/u1/monitored_sources/manual-batch')!['report'] as { analyzed: number }).analyzed).toBe(1);
        innerTubeUp = true;
        expect(db.records.has('users/u1/monitored_sources/manual-batch')).toBe(true);
        db.records.set('users/u1/monitored_sources/source-a', { kind: 'batch', urls: [video], automatic: false });
        db.records.set('users/u1/monitored_sources/source-b', { kind: 'batch', urls: [video], automatic: false });
        const deletedAll = await fetch(`${base}/api/sources`, {
          method: 'DELETE',
          headers: auth,
        });
        expect(deletedAll.status).toBe(200);
        expect([...db.records.keys()].some((key) => key.startsWith('users/u1/monitored_sources/'))).toBe(false);

        db.records.set('users/u1', { subscriptionStatus: 'active', plan: 'creator' });
        const manyVideos = Array.from({ length: 151 }, (_, n) =>
          `https://www.youtube.com/watch?v=${String(n).padStart(11, '0')}`);
        expect((await post('/api/audit/batch', { urls: manyVideos.slice(0, 51) }, auth)).status).toBe(403);
        expect((await post('/api/audit/channel', { url: 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv' }, auth)).status).toBe(200);
        expect((await post('/api/audit/link-in-bio', { url: 'https://bio.example/me' }, auth)).status).toBe(200);
        expect((await post('/api/audit/batch', { urls: [video], automatic: true }, auth)).status).toBe(200);
        expect((await post('/api/audit/link-in-bio', { url: 'https://bio.example/me', automatic: true }, auth)).status).toBe(422);

        const sourcePath = [...db.records.keys()].find((key) =>
          key.startsWith('users/u1/monitored_sources/') && db.records.get(key)?.['automatic'] === true)!;
        const source = db.records.get(sourcePath)!;
        db.records.set(sourcePath, { ...source, nextScanAt: Timestamp.fromMillis(0), report: { items: [] } });
        db.records.set('contracts/c1', {
          userId: 'u1', status: 'active', endDate: Timestamp.now(), brandName: 'Marca',
        });
        db.records.set('contracts/c2', {
          userId: 'u1', status: 'active', endDate: Timestamp.fromMillis(Date.now() + 3 * 86400_000), brandName: 'Segunda',
        });
        db.records.set('users/u1/contracts/c3', {
          status: 'expired', endDate: Timestamp.fromMillis(Date.now() - 7 * 86400_000), brandName: 'Tercera',
        });
        expect((await post('/api/cron/run', {})).status).toBe(401);
        vi.stubEnv('CRON_SECRET', '');
        expect((await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) })).status).toBe(503);
        vi.stubEnv('CRON_SECRET', 'a'.repeat(32));
        db.records.set('_cron_leases/mass-audits', { owner: 'other', expiresAt: Timestamp.fromMillis(Date.now() + 60_000) });
        expect((await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) })).status).toBe(409);
        db.records.delete('_cron_leases/mass-audits');
        const waitForCronDone = async () => {
          await vi.waitFor(() => {
            expect(db.records.has('_cron_leases/mass-audits')).toBe(false);
          });
          await new Promise((resolve) => setTimeout(resolve, 0));
        };
        const cron = await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) });
        expect(cron.status).toBe(200);
        const cronText = await cron.text();
        expect(Buffer.byteLength(cronText, 'utf8')).toBeLessThan(200);
        expect(JSON.parse(cronText)).toMatchObject({
          ok: true,
          status: 'started',
        });
        await waitForCronDone();
        const alerts = [...db.records.entries()].filter(([key]) => key.startsWith('users/u1/alerts/'));
        expect(alerts).toHaveLength(4);
        expect(alerts.map(([, data]) => data['emailStatus'])).toEqual(['sent', 'sent', 'sent', 'sent']);
        expect(alerts.map(([, data]) => data['mensaje'])).toEqual(expect.arrayContaining([
          'Tu contrato con Segunda vence en 3 días.',
          'Hoy venció tu contrato con Marca. Entra a quitar el enlace para no regalar publicidad.',
          'Tu contrato con Tercera ya venció. Recuerda quitar el enlace de tu video.',
        ]));
        expect(mocks.email).toHaveBeenCalledTimes(4);
        expect((await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) })).status).toBe(200);
        await waitForCronDone();
        expect([...db.records.keys()].filter((key) => key.startsWith('users/u1/alerts/'))).toHaveLength(4);
        expect(mocks.email).toHaveBeenCalledTimes(4);
        db.records.delete(alerts[0][0]);
        expect((await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) })).status).toBe(200);
        await waitForCronDone();
        expect([...db.records.keys()].filter((key) => key.startsWith('users/u1/alerts/'))).toHaveLength(3);
        db.records.set('users/u1/alerts/pending', { mensaje: 'Recordatorio', emailStatus: 'pending' });
        mocks.email.mockRejectedValueOnce(new Error('provider unavailable'));
        const cronWithError = await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) });
        expect(cronWithError.status).toBe(200);
        expect(await cronWithError.json()).toMatchObject({ ok: true, status: 'started' });
        await waitForCronDone();
        expect(db.records.get('users/u1/alerts/pending')?.['emailStatus']).toBe('pending');
        expect((await post('/api/cron/run', {}, { 'x-cron-secret': 'a'.repeat(32) })).status).toBe(200);
        await waitForCronDone();
        expect(db.records.get('users/u1/alerts/pending')?.['emailStatus']).toBe('sent');
        const health = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health`);
        expect(health.status).toBe(200);
        expect(await health.json()).toEqual({ ok: true });
        db.records.set('users/u1', { subscriptionStatus: 'active', plan: 'pro' });
        expect((await post('/api/audit/channel', {
          url: 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv', automatic: true,
        }, auth)).status).toBe(200);
        expect((await post('/api/audit/link-in-bio', { url: 'https://bio.example/me', automatic: true }, auth)).status).toBe(200);
        expect((await post('/api/audit/link-in-bio', { url: 'https://bio.example/other', automatic: true }, auth)).status).toBe(422);
        expect((await post('/api/audit/batch', { urls: manyVideos.slice(0, 150) }, auth)).status).toBe(200);
        expect((await post('/api/audit/batch', { urls: manyVideos }, auth)).status).toBe(400);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    });
  });
});
