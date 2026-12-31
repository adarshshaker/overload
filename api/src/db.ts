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

export function createPool(config: Pick<Config, 'databaseUrl'>, logger: Logger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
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
