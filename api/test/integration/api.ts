import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';

import type { AuthTokensResponse } from '@overload/shared';
import type { Express } from 'express';
import type pg from 'pg';
import request from 'supertest';
import { expect, inject } from 'vitest';

import { createApp, type ExternalServices } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { createLogger } from '../../src/logger.js';
import { testConfig } from '../helpers.js';
import { usePool } from './fixtures.js';

export interface ApiAppOptions {
  /** Fakes for the AI provider and Open Food Facts. Tests never call real outside services. */
  services?: ExternalServices;
  /** Captures log lines (at info level). */
  logStream?: Writable;
}

/** No outside calls unless a test provides them: no AI provider, and a fetch that fails. */
const OFFLINE: ExternalServices = {
  ai: null,
  fetch: () => Promise.reject(new Error('tests must not call the network')),
};

export function makeApiApp(
  pool: pg.Pool,
  overrides: Partial<Config> = {},
  options: ApiAppOptions = {},
): Express {
  const config = testConfig({ databaseUrl: inject('databaseUrl'), ...overrides });
  const logger = options.logStream
    ? createLogger({ ...config, logLevel: 'info' }, options.logStream)
    : createLogger(config);
  return createApp({ config, pool, logger, services: { ...OFFLINE, ...options.services } });
}

/** A pool and an app on the shared migrated database, for one test file. */
export function useApi(
  overrides: Partial<Config> = {},
  options: ApiAppOptions = {},
): { pool: pg.Pool; app: Express } {
  const pool = usePool();
  return { pool, app: makeApiApp(pool, overrides, options) };
}

export const PASSWORD = 'correct horse battery';

export interface TestUser extends AuthTokensResponse {
  email: string;
  auth: { Authorization: string };
}

export async function registerUser(app: Express, timeZone?: string): Promise<TestUser> {
  const email = `user-${randomUUID()}@overload.test`;
  const res = await request(app)
    .post('/auth/register')
    .send({ email, password: PASSWORD, ...(timeZone ? { timeZone } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const body = res.body as AuthTokensResponse;
  return { ...body, email, auth: { Authorization: `Bearer ${body.accessToken}` } };
}

/**
 * A registered user with no rows at all: removes the default equipment registration creates,
 * before any device has pulled. For sync tests that assert the exact set of rows a pull or
 * a unique-key conflict involves.
 */
export async function registerEmptyUser(app: Express, pool: pg.Pool): Promise<TestUser> {
  const user = await registerUser(app);
  await pool.query('DELETE FROM user_equipment WHERE user_id = $1', [user.userId]);
  return user;
}

/** Sends a request as the user and checks the status, returning the body. */
export async function call<T = unknown>(
  app: Express,
  user: TestUser,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  path: string,
  options: { body?: unknown; query?: Record<string, string>; status?: number } = {},
): Promise<T> {
  // eslint-disable-next-line security/detect-object-injection -- method is a fixed union of HTTP verbs.
  let req = request(app)[method](path).set(user.auth);
  if (options.query) req = req.query(options.query);
  const res = options.body === undefined ? await req : await req.send(options.body as object);
  expect(res.status, `${method.toUpperCase()} ${path}: ${JSON.stringify(res.body)}`).toBe(
    options.status ?? (method === 'post' ? 201 : method === 'delete' ? 204 : 200),
  );
  return res.body as T;
}
