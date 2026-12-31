import { createHash } from 'node:crypto';

import type pg from 'pg';
import type { Logger } from 'pino';

/**
 * The nightly per-user job: a no-op for now, and the place later work (adaptive maintenance,
 * recovery scores, progression) plugs in.
 *
 * Scheduling: instead of one cron schedule per user (which would need rescheduling on every
 * time-zone change and cleanup on account deletion), a dispatcher runs every 15 minutes and
 * enqueues the job for every user whose local time is in the NIGHTLY_LOCAL_HOUR hour and who
 * hasn't had tonight's run. 04:00 local avoids the hours DST skips or repeats (01:00-03:00).
 *
 * Idempotency, at two levels:
 * - Dispatch: the job id is derived from (user, local date), and pg-boss ignores an insert
 *   whose id exists, so later dispatcher ticks in the same hour enqueue nothing new.
 * - Run: the handler records (user, local date) in nightly_job_runs in the same transaction as
 *   its work, and returns early if the row exists, so a retry after a crash past commit, or a
 *   duplicate job, does nothing twice.
 */

export const DISPATCH_QUEUE = 'nightly-dispatch';
export const NIGHTLY_USER_QUEUE = 'nightly-user';
export const DISPATCH_CRON = '*/15 * * * *';
export const NIGHTLY_LOCAL_HOUR = 4;
const DISPATCH_BATCH = 1_000;

/** Retried with exponential backoff: 30 s, ~1 min, ~2 min, ... capped at 30 min, 6 tries. */
export const NIGHTLY_QUEUE_OPTIONS = {
  retryLimit: 6,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 30 * 60,
  expireInSeconds: 15 * 60,
} as const;

export const DISPATCH_QUEUE_OPTIONS = {
  retryLimit: 3,
  retryDelay: 10,
  retryBackoff: true,
  // A tick that can't run within its own window is superseded by the next one.
  expireInSeconds: 10 * 60,
} as const;

export interface NightlyJobData {
  userId: string;
  localDate: string;
}

/** A stable UUID (version 8, name-based) for one user's job on one local night. */
export function nightlyJobId(userId: string, localDate: string): string {
  const bytes = createHash('sha256')
    .update(`nightly:${userId}:${localDate}`)
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x80, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Users whose local hour is NIGHTLY_LOCAL_HOUR, without tonight's run, in id order (keyset).
const DUE_USERS_SQL = `
SELECT u.id AS user_id, (now() AT TIME ZONE u.time_zone)::date::text AS local_date
FROM users u
WHERE u.deleted_at IS NULL
  AND u.time_zone IN (
    SELECT tz FROM (SELECT DISTINCT time_zone AS tz FROM users WHERE deleted_at IS NULL) z
    WHERE extract(hour FROM now() AT TIME ZONE z.tz) = $1)
  AND ($2::uuid IS NULL OR u.id > $2::uuid)
  AND NOT EXISTS (
    SELECT 1 FROM nightly_job_runs r
    WHERE r.user_id = u.id AND r.local_date = (now() AT TIME ZONE u.time_zone)::date)
ORDER BY u.id
LIMIT $3`;

export interface JobQueue {
  insert(name: string, jobs: { id: string; data: object }[]): Promise<unknown>;
}

/** Enqueues tonight's job for every due user. Returns how many were due. */
export async function dispatchNightly(pool: pg.Pool, queue: JobQueue): Promise<number> {
  let after: string | null = null;
  let total = 0;
  for (;;) {
    const { rows }: pg.QueryResult<{ user_id: string; local_date: string }> = await pool.query(
      DUE_USERS_SQL,
      [NIGHTLY_LOCAL_HOUR, after, DISPATCH_BATCH],
    );
    if (rows.length === 0) break;
    await queue.insert(
      NIGHTLY_USER_QUEUE,
      rows.map((r) => ({
        id: nightlyJobId(r.user_id, r.local_date),
        data: { userId: r.user_id, localDate: r.local_date } satisfies NightlyJobData,
      })),
    );
    total += rows.length;
    if (rows.length < DISPATCH_BATCH) break;
    after = rows.at(-1)?.user_id ?? null;
  }
  return total;
}

/**
 * One user's nightly work. Returns 'done', or 'skipped' when this night already ran or the
 * account is gone (deleted after the job was queued).
 */
export async function runNightly(
  pool: pg.Pool,
  data: NightlyJobData,
  logger: Logger,
): Promise<'done' | 'skipped'> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      `INSERT INTO nightly_job_runs (user_id, local_date)
       SELECT id, $2::date FROM users WHERE id = $1 AND deleted_at IS NULL
       ON CONFLICT (user_id, local_date) DO NOTHING`,
      [data.userId, data.localDate],
    );
    if (claimed.rowCount !== 1) {
      await client.query('ROLLBACK');
      return 'skipped';
    }
    // Later prompts add the nightly work here, inside this transaction, scoped to data.userId.
    await client.query('COMMIT');
    logger.debug({ job: NIGHTLY_USER_QUEUE, localDate: data.localDate }, 'nightly job done');
    return 'done';
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
