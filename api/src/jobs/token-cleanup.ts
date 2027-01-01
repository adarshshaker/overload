import type pg from 'pg';
import type { Logger } from 'pino';

/**
 * Daily cleanup of refresh tokens that expired more than RETENTION_DAYS ago. Expired tokens are
 * already refused at refresh; keeping them a week lets reuse detection and support see recent
 * history. Idempotent by nature: a rerun finds nothing left to delete.
 */

export const TOKEN_CLEANUP_QUEUE = 'refresh-token-cleanup';
/** 03:30 UTC daily: a quiet hour for most users, apart from the nightly dispatcher's ticks. */
export const TOKEN_CLEANUP_CRON = '30 3 * * *';
export const TOKEN_RETENTION_DAYS = 7;
const DELETE_BATCH = 5_000;

export const TOKEN_CLEANUP_QUEUE_OPTIONS = {
  retryLimit: 5,
  retryDelay: 60,
  retryBackoff: true,
  retryDelayMax: 60 * 60,
  expireInSeconds: 30 * 60,
} as const;

// Small batches keep each statement's locks short on a large table.
const DELETE_EXPIRED_SQL = `
DELETE FROM refresh_tokens WHERE id IN (
  SELECT id FROM refresh_tokens
  WHERE expires_at < now() - make_interval(days => $1::int)
  LIMIT $2
)`;

/** Deletes every refresh token expired more than TOKEN_RETENTION_DAYS ago. Returns the count. */
export async function cleanupExpiredRefreshTokens(
  pool: pg.Pool,
  logger: Logger,
  options: { batchSize?: number } = {},
): Promise<number> {
  const batch = options.batchSize ?? DELETE_BATCH;
  let deleted = 0;
  for (;;) {
    const { rowCount } = await pool.query(DELETE_EXPIRED_SQL, [TOKEN_RETENTION_DAYS, batch]);
    deleted += rowCount ?? 0;
    if ((rowCount ?? 0) < batch) break;
  }
  logger.info({ job: TOKEN_CLEANUP_QUEUE, deleted }, 'refresh token cleanup');
  return deleted;
}
