import compression from 'compression';
import cors from 'cors';
import express, { type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type pg from 'pg';
import type { Logger } from 'pino';

import { createRequireAuth } from './auth/middleware.js';
import { createAuthService } from './auth/service.js';
import { createAccessTokenService } from './auth/tokens.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { createErrorHandler, notFoundHandler } from './errors.js';
import { type AnyRoute, mountRoute } from './http/route.js';
import { createHttpLogger } from './logger.js';
import { createAuthRoutes } from './routes/auth.js';
import { createExerciseRoutes } from './routes/exercises.js';
import { createFoodAi } from './ai/food-ai.js';
import { type AiProvider, createOpenAiProvider } from './ai/provider.js';
import {
  createBarcodeLookup,
  createOpenFoodFactsClient,
  type FetchLike,
} from './food/open-food-facts.js';
import { createAccountRoutes } from './routes/account.js';
import { createBodyRoutes } from './routes/body.js';
import { createFoodRoutes } from './routes/food.js';
import { createHealthRouter } from './routes/health.js';
import { createNutritionRoutes } from './routes/nutrition.js';
import { createProfileRoutes } from './routes/profile.js';
import { createProgramRoutes } from './routes/programs.js';
import { createSyncRoutes } from './routes/sync.js';
import { createWorkoutRoutes } from './routes/workouts.js';

export const JSON_BODY_LIMIT = '100kb';
/** A full sync batch (500 changes) needs more room than other requests. */
export const SYNC_PUSH_BODY_LIMIT = '1mb';

export interface AppDeps {
  config: Config;
  /** The connection pool every route uses. Nothing connects until a query runs. */
  pool: pg.Pool;
  /** Readiness probe target. Defaults to the pool; unit tests pass a stub. */
  db?: Db;
  logger: Logger;
  /** Outside services, replaceable in tests. Defaults: the real providers from config. */
  services?: ExternalServices;
}

export interface ExternalServices {
  /** The model provider. Default: OpenAI when OPENAI_API_KEY is set, else none (AI routes 503). */
  ai?: AiProvider | null;
  /** fetch used for Open Food Facts. Default: global fetch. */
  fetch?: FetchLike;
}

/** Every API route, public and authenticated, in mount order. Also the source of docs/API.md. */
export function createRoutes(
  config: Config,
  pool: pg.Pool,
  logger?: Logger,
  services: ExternalServices = {},
): AnyRoute[] {
  const tokens = createAccessTokenService(config.jwt);
  const ai =
    services.ai !== undefined
      ? services.ai
      : config.ai.apiKey === undefined
        ? null
        : createOpenAiProvider({
            apiKey: config.ai.apiKey,
            model: config.ai.model,
            timeoutMs: config.ai.timeoutMs,
          });
  const fetchProduct = createOpenFoodFactsClient({
    ...config.openFoodFacts,
    ...(services.fetch ? { fetch: services.fetch } : {}),
  });
  return [
    ...createAuthRoutes(createAuthService(pool, tokens), config),
    ...createAccountRoutes(pool, config),
    ...createProfileRoutes(pool),
    ...createBodyRoutes(pool),
    ...createNutritionRoutes(pool),
    ...createFoodRoutes(pool, config, {
      foodAi: ai && logger ? createFoodAi(ai, logger, config.ai.timeoutMs) : undefined,
      lookupBarcode: createBarcodeLookup(pool, fetchProduct, logger),
    }),
    ...createExerciseRoutes(pool),
    ...createProgramRoutes(pool),
    ...createWorkoutRoutes(pool),
    ...createSyncRoutes(pool),
  ];
}

export function createApp({ config, pool, db = pool, logger, services }: AppDeps): Express {
  const app = express();

  // Must match the real number of proxy hops, or per-IP rate limiting is wrong (see TRUST_PROXY).
  app.set('trust proxy', config.trustProxy);

  app.use(createHttpLogger(logger));
  app.use(helmet());
  app.use(compression());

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

  app.use('/sync/push', express.json({ limit: SYNC_PUSH_BODY_LIMIT, strict: true }));
  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));

  app.use(createHealthRouter(db));

  const requireAuth = createRequireAuth(createAccessTokenService(config.jwt), pool);
  const options = { requireAuth, validateResponses: config.nodeEnv !== 'production' };
  const routes = createRoutes(config, pool, logger, services);
  // mountRoute puts requireAuth in front of every route with auth: true. A unit test checks that
  // only /auth/* routes are public.
  const router = express.Router();
  for (const route of routes) mountRoute(router, route, options);
  app.use(router);

  app.use(notFoundHandler);
  app.use(createErrorHandler(config));

  return app;
}
