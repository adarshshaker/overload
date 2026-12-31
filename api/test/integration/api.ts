import { randomUUID } from 'node:crypto';

import type { AuthTokensResponse } from '@overload/shared';
import type { Express } from 'express';
import type pg from 'pg';
import request from 'supertest';
import { expect, inject } from 'vitest';

import { createApp } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { createLogger } from '../../src/logger.js';
import { testConfig } from '../helpers.js';
import { usePool } from './fixtures.js';

export function makeApiApp(pool: pg.Pool, overrides: Partial<Config> = {}): Express {
  const config = testConfig({ databaseUrl: inject('databaseUrl'), ...overrides });
  return createApp({ config, pool, logger: createLogger(config) });
}

/** A pool and an app on the shared migrated database, for one test file. */
export function useApi(overrides: Partial<Config> = {}): { pool: pg.Pool; app: Express } {
  const pool = usePool();
  return { pool, app: makeApiApp(pool, overrides) };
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
