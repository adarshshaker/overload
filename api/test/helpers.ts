import { Writable } from 'node:stream';

import type { Express } from 'express';
import pg from 'pg';

import { createApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import type { Db } from '../src/db.js';
import { createLogger } from '../src/logger.js';

export const ALLOWED_ORIGIN = 'https://app.overload.test';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    nodeEnv: 'test',
    port: 0,
    logLevel: 'silent',
    databaseUrl: 'postgres://user:pass@localhost:5432/overload_test',
    corsOrigins: [ALLOWED_ORIGIN],
    rateLimit: { windowMs: 60_000, max: 1_000 },
    trustProxy: false,
    jwt: {
      secret: new Uint8Array(Buffer.alloc(32, 7)),
      issuer: 'overload-api-test',
      audience: 'overload-app-test',
    },
    dbPoolMax: 5,
    authRateLimit: { windowMs: 60_000, ipMax: 10_000, emailMax: 10_000 },
    ai: {
      apiKey: 'test-key-not-real',
      model: 'test-model',
      timeoutMs: 2_000,
      rateLimit: { windowMs: 60_000, max: 1_000 },
      dailyCap: 1_000,
    },
    exportDailyLimit: 1_000,
    openFoodFacts: { userAgent: 'Overload/test (tests@overload.test)', timeoutMs: 2_000 },
    ...overrides,
  };
}

export const healthyDb: Db = { query: () => Promise.resolve({ rows: [{ '?column?': 1 }] }) };

export function failingDb(message = 'connect ECONNREFUSED 127.0.0.1:5432'): Db {
  return { query: () => Promise.reject(new Error(message)) };
}

/** Collects every log line written by a pino logger. */
export function captureStream(): { stream: Writable; lines: () => string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { stream, lines: () => chunks.join('').split('\n').filter(Boolean) };
}

export function makeApp(
  options: { config?: Partial<Config>; db?: Db; logStream?: Writable } = {},
): Express {
  const config = testConfig(options.config);
  const logger = options.logStream
    ? createLogger({ ...config, logLevel: 'info' }, options.logStream)
    : createLogger(config);
  // pg.Pool connects lazily: unit tests that never reach a route's query never touch it.
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  return createApp({ config, pool, db: options.db ?? healthyDb, logger });
}
