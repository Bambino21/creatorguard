import express from 'express';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createContractReviewRouter } from '../contract-review-routes';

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
});
