import type { Queryable } from './db.js';
import { AppError } from './errors.js';

export type UsageCounter = 'ai_request' | 'data_export';

/**
 * Takes one unit of a per-user daily quota, counted in Postgres so it survives restarts and is
 * shared by every instance. The day is the user's local date. Atomic: the increment only
 * happens while the count is under the cap, so concurrent requests can't overshoot it.
 * Returns false when the quota for today is used up.
 */
export async function takeDailyQuota(
  db: Queryable,
  userId: string,
  counter: UsageCounter,
  cap: number,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO usage_counters (user_id, counter, local_date, count)
     SELECT u.id, $2, (now() AT TIME ZONE u.time_zone)::date, 1
     FROM users u WHERE u.id = $1 AND $3::int >= 1
     ON CONFLICT (user_id, counter, local_date) DO UPDATE
       SET count = usage_counters.count + 1, updated_at = now()
       WHERE usage_counters.count < $3::int`,
    [userId, counter, cap],
  );
  return rowCount === 1;
}

export function dailyQuotaExceeded(what: string): AppError {
  return new AppError(
    429,
    'DAILY_LIMIT_REACHED',
    `Daily ${what} limit reached. Try again tomorrow.`,
  );
}
