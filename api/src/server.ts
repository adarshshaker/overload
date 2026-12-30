import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createLogger } from './logger.js';

const result = loadConfig(process.env);
if (!result.ok) {
  process.stderr.write(
    `Invalid configuration. Fix these environment variables (see .env.example):\n${result.errors
      .map((error) => `  - ${error}`)
      .join('\n')}\n`,
  );
  process.exit(1);
}

const { config } = result;
const logger = createLogger(config);
const pool = createPool(config);
pool.on('error', (err) => {
  logger.error({ err }, 'idle database client error');
});

const app = createApp({ config, db: pool, logger });
const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'api listening');
});

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close(() => {
    pool
      .end()
      .catch((err: unknown) => {
        logger.error({ err }, 'error closing database pool');
      })
      .finally(() => {
        process.exit(0);
      });
  });
  setTimeout(() => {
    logger.error('forced shutdown after timeout');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
