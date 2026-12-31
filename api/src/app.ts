import cors from 'cors';
import express, { type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Logger } from 'pino';

import type { Config } from './config.js';
import type { Db } from './db.js';
import { createErrorHandler, notFoundHandler } from './errors.js';
import { createHttpLogger } from './logger.js';
import { createHealthRouter } from './routes/health.js';

export const JSON_BODY_LIMIT = '100kb';

export interface AppDeps {
  config: Config;
  db: Db;
  logger: Logger;
}

export function createApp({ config, db, logger }: AppDeps): Express {
  const app = express();

  // Must match the real number of proxy hops, or per-IP rate limiting is wrong (see TRUST_PROXY).
  app.set('trust proxy', config.trustProxy);

  app.use(createHttpLogger(logger));
  app.use(helmet());

  const allowedOrigins = new Set(config.corsOrigins);
  app.use(
    cors({
      // Requests without an Origin header (the native app, server-to-server) are not CORS
      // requests. Disallowed browser origins get no CORS headers, so the browser blocks them.
      origin: (origin, callback) => {
        callback(null, origin === undefined || allowedOrigins.has(origin));
      },
      credentials: false,
      maxAge: 600,
    }),
  );

  // Global default limit. In-memory store: fine for one instance only (see docs/SETUP.md).
  app.use(
    rateLimit({
      windowMs: config.rateLimit.windowMs,
      limit: config.rateLimit.max,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      // Liveness probes must never be throttled, or the platform would restart a healthy process.
      skip: (req) => req.path === '/health',
      message: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
    }),
  );

  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));

  app.use(createHealthRouter(db));

  app.use(notFoundHandler);
  app.use(createErrorHandler(config));

  return app;
}
