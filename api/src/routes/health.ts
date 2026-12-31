import type { HealthResponse } from '@overload/shared';
import { Router } from 'express';

import type { Db } from '../db.js';

export const READY_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export function createHealthRouter(db: Db, readyTimeoutMs = READY_TIMEOUT_MS): Router {
  const router = Router();

  /** Liveness: no auth, no dependencies, nothing but the status. */
  router.get('/health', (_req, res) => {
    const body: HealthResponse = { status: 'ok' };
    res.json(body);
  });

  /** Readiness: the database answers. Failure details are logged, never returned. */
  router.get('/ready', async (req, res) => {
    try {
      await withTimeout(db.query('SELECT 1'), readyTimeoutMs);
      res.json({ status: 'ready' });
    } catch (err) {
      req.log.warn({ err }, 'readiness check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  return router;
}
