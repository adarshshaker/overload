import { PgBoss } from 'pg-boss';
import { afterAll, describe, expect, inject, it } from 'vitest';

import {
  dispatchNightly,
  type JobQueue,
  NIGHTLY_LOCAL_HOUR,
  NIGHTLY_QUEUE_OPTIONS,
  NIGHTLY_USER_QUEUE,
  nightlyJobId,
  runNightly,
} from '../../src/jobs/nightly.js';
import { createLogger } from '../../src/logger.js';
import { createUser, usePool } from './fixtures.js';

const pool = usePool();
const logger = createLogger({ logLevel: 'silent', nodeEnv: 'test' });

/** A real IANA zone whose local hour right now is (or is not) the nightly hour. */
async function zoneAtHour(atNightlyHour: boolean): Promise<string> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT name FROM pg_timezone_names
     WHERE (extract(hour FROM now() AT TIME ZONE name) = $1) = $2
       -- The users.time_zone check, minus its existence lookup (name comes from the view).
       AND (name = 'UTC' OR name ~ '^[A-Z][A-Za-z_]+(/[A-Za-z0-9_+-]+)+$')
       AND name !~ '^(posix|right)/'
       -- Not within 2 minutes of the hour boundary, so the test can't straddle it.
       AND extract(minute FROM now() AT TIME ZONE name) BETWEEN 1 AND 57
     ORDER BY name LIMIT 1`,
    [NIGHTLY_LOCAL_HOUR, atNightlyHour],
  );
  const name = rows[0]?.name;
  if (!name) throw new Error('no suitable time zone right now');
  return name;
}

async function localDate(timeZone: string): Promise<string> {
  const { rows } = await pool.query<{ d: string }>(
    `SELECT (now() AT TIME ZONE $1)::date::text AS d`,
    [timeZone],
  );
  return rows[0]?.d ?? '';
}

function fakeQueue() {
  const jobs: { id: string; data: object }[] = [];
  const queue: JobQueue = {
    insert: (_name, batch) => {
      jobs.push(...batch);
      return Promise.resolve(null);
    },
  };
  return { jobs, queue };
}

describe('nightly job', () => {
  it('dispatches only users at their local nightly hour, with a stable id per night', async () => {
    const dueZone = await zoneAtHour(true);
    const due = await createUser(pool, { timeZone: dueZone });
    const notDue = await createUser(pool, { timeZone: await zoneAtHour(false) });

    const first = fakeQueue();
    await dispatchNightly(pool, first.queue);
    const ids = new Set(first.jobs.map((j) => (j.data as { userId: string }).userId));
    expect(ids.has(due)).toBe(true);
    expect(ids.has(notDue)).toBe(false);
    const job = first.jobs.find((j) => (j.data as { userId: string }).userId === due);
    const date = await localDate(dueZone);
    expect(job).toEqual({ id: nightlyJobId(due, date), data: { userId: due, localDate: date } });

    // A second tick in the same hour produces the same id, which pg-boss ignores (below).
    const second = fakeQueue();
    await dispatchNightly(pool, second.queue);
    expect(second.jobs.find((j) => (j.data as { userId: string }).userId === due)?.id).toBe(
      job?.id,
    );
  });

  it('runs once per user per night: retries and duplicates are no-ops', async () => {
    const user = await createUser(pool);
    const data = { userId: user, localDate: '2026-12-31' };
    expect(await runNightly(pool, data, logger)).toBe('done');
    expect(await runNightly(pool, data, logger)).toBe('skipped');
    expect(await runNightly(pool, { ...data, localDate: '2027-01-01' }, logger)).toBe('done');

    // Once tonight has run, the dispatcher stops selecting the user.
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM nightly_job_runs WHERE user_id = $1',
      [user],
    );
    expect(rows[0]?.n).toBe(2);
  });

  it('skips a job for an account deleted after it was queued', async () => {
    const user = await createUser(pool);
    await pool.query('DELETE FROM users WHERE id = $1', [user]);
    expect(await runNightly(pool, { userId: user, localDate: '2026-12-31' }, logger)).toBe(
      'skipped',
    );
  });

  describe('with pg-boss', () => {
    const boss = new PgBoss({
      connectionString: inject('databaseUrl'),
      schema: 'pgboss_test',
      max: 2,
    });
    afterAll(async () => {
      await boss.stop({ graceful: false });
    });

    it('enqueues one job per user per night however often dispatch runs, with retry backoff', async () => {
      await boss.start();
      await boss.createQueue(NIGHTLY_USER_QUEUE, NIGHTLY_QUEUE_OPTIONS);
      const due = await createUser(pool, { timeZone: await zoneAtHour(true) });

      await dispatchNightly(pool, boss);
      await dispatchNightly(pool, boss);
      const { rows } = await pool.query<{
        id: string;
        retry_limit: number;
        retry_backoff: boolean;
        retry_delay: number;
      }>(
        `SELECT id, retry_limit, retry_backoff, retry_delay FROM pgboss_test.job
         WHERE name = $1 AND data->>'userId' = $2`,
        [NIGHTLY_USER_QUEUE, due],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ retry_limit: 6, retry_backoff: true, retry_delay: 30 });
    });
  });
});
