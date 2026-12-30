import pg from 'pg';

import type { Config } from './config.js';

/** The minimal database surface the app needs. `pg.Pool` satisfies it; tests can stub it. */
export interface Db {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

export function createPool(config: Pick<Config, 'databaseUrl'>): pg.Pool {
  return new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
    connectionTimeoutMillis: 2_000,
    idleTimeoutMillis: 30_000,
  });
}
