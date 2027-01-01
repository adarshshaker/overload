import { createHash, randomUUID } from 'node:crypto';

import { PgBoss } from 'pg-boss';
import { afterAll, describe, expect, inject, it } from 'vitest';

import {
  cleanupExpiredRefreshTokens,
  TOKEN_CLEANUP_CRON,
  TOKEN_CLEANUP_QUEUE,
  TOKEN_CLEANUP_QUEUE_OPTIONS,
} from '../../src/jobs/token-cleanup.js';
import { createLogger } from '../../src/logger.js';
import { createUser, usePool } from './fixtures.js';

const pool = usePool();
const logger = createLogger({ logLevel: 'silent', nodeEnv: 'test' });

/** A refresh token that expired (negative) or expires (positive) this many days from now. */
async function token(
  userId: string,
  expiresInDays: number,
  replacedBy: string | null = null,
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, replaced_by,
       created_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5::int), $6,
       now() + make_interval(days => $5::int - 30))`,
    [id, userId, createHash('sha256').update(id).digest(), randomUUID(), expiresInDays, replacedBy],
  );
  return id;
}

async function remaining(userIds: string[]): Promise<Set<string>> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM refresh_tokens WHERE user_id = ANY($1::uuid[])',
    [userIds],
  );
  return new Set(rows.map((row) => row.id));
}

describe('refresh token cleanup', () => {
  it('deletes tokens expired more than 7 days ago, in batches, and keeps the rest', async () => {
    const a = await createUser(pool);
    const b = await createUser(pool);
    const live = await token(a, 20);
    const justExpired = await token(a, -1);
    const sixDays = await token(b, -6);
    const old = [await token(a, -8), await token(a, -30), await token(b, -8), await token(b, -365)];
    // A kept token whose replacement link points at a deleted one: the link is cleared.
    const replacedOld = await token(a, -6, old[0]);

    // Batches of 2 for 4 old tokens (plus any other test's): the loop runs past one batch.
    const deleted = await cleanupExpiredRefreshTokens(pool, logger, { batchSize: 2 });
    expect(deleted).toBeGreaterThanOrEqual(4);

    expect(await remaining([a, b])).toEqual(new Set([live, justExpired, sixDays, replacedOld]));
    const { rows } = await pool.query<{ replaced_by: string | null }>(
      'SELECT replaced_by FROM refresh_tokens WHERE id = $1',
      [replacedOld],
    );
    expect(rows[0]?.replaced_by).toBeNull();

    // Idempotent: a second run finds nothing of these users' to delete.
    await cleanupExpiredRefreshTokens(pool, logger);
    expect(await remaining([a, b])).toEqual(new Set([live, justExpired, sixDays, replacedOld]));
  });

  describe('with pg-boss', () => {
    const boss = new PgBoss({
      connectionString: inject('databaseUrl'),
      schema: 'pgboss_token_test',
      max: 2,
    });
    afterAll(async () => {
      await boss.stop({ graceful: false });
    });

    it('is scheduled daily with retry backoff, and a queued job runs the cleanup', async () => {
      await boss.start();
      await boss.createQueue(TOKEN_CLEANUP_QUEUE, TOKEN_CLEANUP_QUEUE_OPTIONS);
      await boss.schedule(TOKEN_CLEANUP_QUEUE, TOKEN_CLEANUP_CRON, null, { tz: 'UTC' });

      const { rows: schedules } = await pool.query<{ cron: string; timezone: string }>(
        'SELECT cron, timezone FROM pgboss_token_test.schedule WHERE name = $1',
        [TOKEN_CLEANUP_QUEUE],
      );
      expect(schedules).toEqual([{ cron: '30 3 * * *', timezone: 'UTC' }]);
      const { rows: queues } = await pool.query<{ retry_limit: number; retry_backoff: boolean }>(
        'SELECT retry_limit, retry_backoff FROM pgboss_token_test.queue WHERE name = $1',
        [TOKEN_CLEANUP_QUEUE],
      );
      expect(queues).toEqual([{ retry_limit: 5, retry_backoff: true }]);

      const user = await createUser(pool);
      const expired = await token(user, -10);
      const kept = await token(user, 5);
      const done = new Promise<void>((resolve, reject) => {
        boss
          .work(TOKEN_CLEANUP_QUEUE, { pollingIntervalSeconds: 0.5 }, async () => {
            await cleanupExpiredRefreshTokens(pool, logger);
            resolve();
          })
          .catch(reject);
      });
      await boss.send(TOKEN_CLEANUP_QUEUE, {});
      await done;

      const left = await remaining([user]);
      expect(left.has(expired)).toBe(false);
      expect(left.has(kept)).toBe(true);
    });
  });
});
