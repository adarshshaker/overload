import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createPool } from '../../src/db.js';
import { createLogger } from '../../src/logger.js';
import { testConfig } from '../helpers.js';
import { startPostgres } from './postgres.js';

describe('API against a real Postgres (Testcontainers)', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let pool: pg.Pool | undefined;

  beforeAll(async () => {
    container = await startPostgres();
    pool = createPool(
      { databaseUrl: container.getConnectionUri() },
      createLogger({ logLevel: 'silent', nodeEnv: 'test' }),
    );
  });

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  function app() {
    if (!pool || !container) throw new Error('database not started');
    const config = testConfig({ databaseUrl: container.getConnectionUri() });
    return createApp({ config, db: pool, logger: createLogger(config) });
  }

  it('GET /ready returns 200 when the database is up', async () => {
    const res = await request(app()).get('/ready').expect(200);
    expect(res.body).toEqual({ status: 'ready' });
  });

  it('runs Postgres 16 with the pgvector extension available', async () => {
    if (!pool) throw new Error('database not started');
    const version = await pool.query<{ server_version_num: string }>('SHOW server_version_num');
    expect(version.rows[0]?.server_version_num).toMatch(/^16/);

    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    const distance = await pool.query<{ distance: number }>(
      'SELECT $1::vector <-> $2::vector AS distance',
      ['[1,2,3]', '[1,2,4]'],
    );
    expect(distance.rows[0]?.distance).toBe(1);
  });

  // Runs last: it stops the container.
  it('GET /ready returns 503 once the database goes away', async () => {
    const server = app();
    await container?.stop();
    container = undefined;
    const res = await request(server).get('/ready').expect(503);
    expect(res.body).toEqual({ status: 'unavailable' });
  });
});
