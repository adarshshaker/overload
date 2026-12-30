import pg from 'pg';
import type { Logger } from 'pino';

import type { Config } from './config.js';

/** The minimal database surface the app needs. `pg.Pool` satisfies it; tests can stub it. */
export interface Db {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

export function createPool(config: Pick<Config, 'databaseUrl'>, logger: Logger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
    connectionTimeoutMillis: 2_000,
    idleTimeoutMillis: 30_000,
  });
  // Idle clients emit 'error' when the server drops them (restart, failover). Without a
  // listener that error crashes the process; with one, the pool discards the client and
  // reconnects on the next query.
  pool.on('error', (err) => {
    logger.error({ err }, 'idle database client error');
  });
  return pool;
}
