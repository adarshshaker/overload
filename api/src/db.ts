import pg from 'pg';
import type { Logger } from 'pino';

import type { Config } from './config.js';

/** The minimal database surface the app needs. `pg.Pool` satisfies it; tests can stub it. */
export interface Db {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

/** Anything that can run a typed query: the pool or a client checked out for a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

function parseSafeInteger(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError('int8 value exceeds Number.MAX_SAFE_INTEGER');
  }
  return n;
}

/**
 * Per-pool type parsers (not global):
 * - NUMERIC -> number. Every numeric column is bounded well inside double precision.
 * - INT8 -> number, throwing instead of silently losing precision (counts, sync_version).
 * - DATE -> 'YYYY-MM-DD' string. Local dates must never pass through a JS Date, which would
 *   shift them by the server's time zone.
 */
export function createTypeOverrides(): pg.TypeOverrides {
  const types = new pg.TypeOverrides();
  types.setTypeParser(pg.types.builtins.NUMERIC, Number.parseFloat);
  types.setTypeParser(pg.types.builtins.INT8, parseSafeInteger);
  types.setTypeParser(pg.types.builtins.DATE, (value) => value);
  return types;
}

/** Server-side limit for any single statement. Runaway queries fail instead of piling up. */
export const STATEMENT_TIMEOUT_MS = 5_000;

export function createPool(
  config: Pick<Config, 'databaseUrl'> & Partial<Pick<Config, 'dbPoolMax'>>,
  logger: Logger,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax ?? 10,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    connectionTimeoutMillis: 2_000,
    idleTimeoutMillis: 30_000,
    types: createTypeOverrides(),
  });
  // Idle clients emit 'error' when the server drops them (restart, failover). Without a
  // listener that error crashes the process; with one, the pool discards the client and
  // reconnects on the next query.
  pool.on('error', (err) => {
    logger.error({ err }, 'idle database client error');
  });
  return pool;
}

/**
 * Runs fn in a transaction that first takes the user's write lock (a transaction-scoped advisory
 * lock keyed by the user id). Every write to a user's synced rows goes through here, and
 * /sync/pull takes the same lock in shared mode, so a pull never runs while one of the user's
 * write transactions is in flight. Without it, a transaction holding a lower sync_version could
 * commit after a pull had already returned a higher one, and the client would never see it.
 */
export async function withUserTransaction<T>(
  pool: pg.Pool,
  userId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [userId]);
    return fn(client);
  });
}

/** Runs fn inside BEGIN/COMMIT on one client, rolling back if it throws. */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
