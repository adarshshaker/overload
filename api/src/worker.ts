import { PgBoss } from 'pg-boss';

import { loadWorkerConfig } from './config.js';
import { createPool } from './db.js';
import {
  cleanupExpiredRefreshTokens,
  TOKEN_CLEANUP_CRON,
  TOKEN_CLEANUP_QUEUE,
  TOKEN_CLEANUP_QUEUE_OPTIONS,
} from './jobs/token-cleanup.js';
import {
  dispatchNightly,
  DISPATCH_CRON,
  DISPATCH_QUEUE,
  DISPATCH_QUEUE_OPTIONS,
  NIGHTLY_QUEUE_OPTIONS,
  NIGHTLY_USER_QUEUE,
  type NightlyJobData,
  runNightly,
} from './jobs/nightly.js';
import { createLogger } from './logger.js';

/**
 * The background worker: a separate process from the web server (`pnpm --filter @overload/api
 * worker`). pg-boss keeps its queues in the `pgboss` schema of the same database and creates
 * or upgrades that schema itself on start. Several workers may run at once: pg-boss hands each
 * job to one of them, and its cron runs a schedule once per tick across all instances.
 */

const result = loadWorkerConfig(process.env);
if (!result.ok) {
  process.stderr.write(
    `Invalid configuration. Fix these environment variables (see .env.example):\n${result.errors
      .map((error) => `  - ${error}`)
      .join('\n')}\n`,
  );
  process.exit(1);
}

const { config } = result;
const logger = createLogger(config, undefined, 'overload-worker');
const pool = createPool(config, logger);
const boss = new PgBoss({ connectionString: config.databaseUrl, schema: 'pgboss', max: 4 });

boss.on('error', (err: unknown) => {
  logger.error({ err }, 'pg-boss error');
});

async function start(): Promise<void> {
  await boss.start();
  await boss.createQueue(DISPATCH_QUEUE, DISPATCH_QUEUE_OPTIONS).catch(ignoreExists);
  await boss.createQueue(NIGHTLY_USER_QUEUE, NIGHTLY_QUEUE_OPTIONS).catch(ignoreExists);
  // UTC cron: the dispatcher itself works out who is at their local nightly hour.
  await boss.schedule(DISPATCH_QUEUE, DISPATCH_CRON, null, { tz: 'UTC' });
  await boss.createQueue(TOKEN_CLEANUP_QUEUE, TOKEN_CLEANUP_QUEUE_OPTIONS).catch(ignoreExists);
  await boss.schedule(TOKEN_CLEANUP_QUEUE, TOKEN_CLEANUP_CRON, null, { tz: 'UTC' });

  await boss.work(DISPATCH_QUEUE, async () => {
    const due = await dispatchNightly(pool, boss);
    logger.info({ job: DISPATCH_QUEUE, due }, 'nightly dispatch');
  });
  await boss.work<NightlyJobData>(NIGHTLY_USER_QUEUE, { batchSize: 10 }, async (jobs) => {
    for (const job of jobs) await runNightly(pool, job.data, logger);
  });
  await boss.work(TOKEN_CLEANUP_QUEUE, async () => {
    await cleanupExpiredRefreshTokens(pool, logger);
  });
  logger.info('worker started');
}

/** createQueue on an existing queue keeps its settings; that is not an error at startup. */
function ignoreExists(err: unknown): void {
  if (err instanceof Error && /exists/i.test(err.message)) return;
  throw err;
}

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutting down');
  // Lets active jobs finish (up to the timeout); unfinished ones are retried by another worker.
  boss
    .stop({ graceful: true, timeout: 20_000 })
    .then(() => pool.end())
    .catch((err: unknown) => {
      logger.error({ err }, 'error during worker shutdown');
    })
    .finally(() => {
      process.exit(0);
    });
  setTimeout(() => {
    logger.error('forced worker shutdown after timeout');
    process.exit(1);
  }, 30_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start().catch((err: unknown) => {
  logger.error({ err }, 'worker failed to start');
  process.exit(1);
});
