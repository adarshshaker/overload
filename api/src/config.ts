import { z } from 'zod';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

/** A single origin such as `https://app.example.com`: scheme, host and optional port, no path. */
const originSchema = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
    } catch {
      return false;
    }
  },
  {
    error: 'each entry must be an origin like https://app.example.com (no path or trailing slash)',
  },
);

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: 'must be a postgres:// or postgresql:// URL',
  }),
  CORS_ORIGINS: z
    .string({ error: 'is required (comma-separated list of allowed origins)' })
    .transform((value) =>
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    )
    .pipe(z.array(originSchema).min(1, 'must list at least one origin')),
  RATE_LIMIT_WINDOW_MS: positiveInt(15 * 60 * 1000),
  RATE_LIMIT_MAX: positiveInt(300),
  /**
   * Express `trust proxy`. `false` (default) trusts no proxy, so the client IP is the socket
   * address. Behind one reverse proxy (e.g. Railway) set it to `1`. Per-IP rate limiting is only
   * correct when this matches the real number of proxy hops.
   */
  /**
   * HMAC key for access-token JWTs (HS256), base64-encoded, at least 32 random bytes.
   * Generate with `openssl rand -base64 48`.
   */
  JWT_SECRET: z
    .string({ error: 'is required (base64, at least 32 random bytes)' })
    .refine((value) => /^[A-Za-z0-9+/_-]+={0,2}$/.test(value), {
      error: 'must be base64-encoded',
    })
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((key) => key.length >= 32, { error: 'must decode to at least 32 bytes' }),
  JWT_ISSUER: z.string().min(1).max(200).default('overload-api'),
  JWT_AUDIENCE: z.string().min(1).max(200).default('overload-app'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Auth routes: requests per client IP per AUTH_RATE_LIMIT_WINDOW_MS. */
  AUTH_RATE_LIMIT_WINDOW_MS: positiveInt(15 * 60 * 1000),
  AUTH_RATE_LIMIT_IP_MAX: positiveInt(30),
  /** Failed login/register attempts per email per window before a temporary lock-out. */
  AUTH_RATE_LIMIT_EMAIL_MAX: positiveInt(5),
  /**
   * OpenAI API key for label scans and food estimates. Optional: without it those two endpoints
   * answer 503 AI_UNAVAILABLE and everything else works. Server-side only, never logged.
   */
  OPENAI_API_KEY: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === undefined || value === '' ? undefined : value)),
  /** A vision-capable model that supports structured outputs (json_schema, strict). */
  OPENAI_MODEL: z.string().trim().min(1).max(100).default('gpt-5.4-mini'),
  /** Per AI request, including the model's own time. */
  AI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  /** Per-user burst limit across both AI endpoints: AI_RATE_LIMIT_MAX per AI_RATE_LIMIT_WINDOW_MS. */
  AI_RATE_LIMIT_WINDOW_MS: positiveInt(60_000),
  AI_RATE_LIMIT_MAX: positiveInt(6),
  /** Per-user AI requests per local day, counted in Postgres. */
  AI_DAILY_REQUEST_CAP: positiveInt(50),
  /** Per-user data exports per local day. */
  EXPORT_DAILY_LIMIT: positiveInt(3),
  /**
   * Contact for the Open Food Facts User-Agent, which they require ("AppName/Version (contact)").
   * An email or URL that reaches whoever runs this deployment.
   */
  OPEN_FOOD_FACTS_CONTACT: z
    .string()
    .trim()
    .max(200)
    .regex(/^[^\r\n()]*$/, 'must be one line without parentheses')
    .default(''),
  OPEN_FOOD_FACTS_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  TRUST_PROXY: z
    .string()
    .regex(/^(false|\d+)$/, 'must be "false" or a number of proxy hops')
    .default('false')
    .transform((value) => (value === 'false' || value === '0' ? false : Number(value))),
});

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  databaseUrl: string;
  corsOrigins: readonly string[];
  rateLimit: { windowMs: number; max: number };
  trustProxy: false | number;
  jwt: { secret: Uint8Array; issuer: string; audience: string };
  dbPoolMax: number;
  authRateLimit: { windowMs: number; ipMax: number; emailMax: number };
  ai: {
    /** Undefined when AI is not configured. */
    apiKey: string | undefined;
    model: string;
    timeoutMs: number;
    rateLimit: { windowMs: number; max: number };
    dailyCap: number;
  };
  exportDailyLimit: number;
  openFoodFacts: { userAgent: string; timeoutMs: number };
}

/** The background worker's settings: only what it uses, so it holds no API secrets. */
export interface WorkerConfig {
  nodeEnv: Config['nodeEnv'];
  logLevel: Config['logLevel'];
  databaseUrl: string;
  dbPoolMax: number;
}

const workerConfigSchema = configSchema.pick({
  NODE_ENV: true,
  LOG_LEVEL: true,
  DATABASE_URL: true,
  DB_POOL_MAX: true,
});

export type WorkerConfigResult =
  { ok: true; config: WorkerConfig } | { ok: false; errors: string[] };

export function loadWorkerConfig(env: Record<string, string | undefined>): WorkerConfigResult {
  const parsed = workerConfigSchema.safeParse(env);
  if (!parsed.success) return { ok: false, errors: describeIssues(parsed.error) };
  return {
    ok: true,
    config: {
      nodeEnv: parsed.data.NODE_ENV,
      logLevel: parsed.data.LOG_LEVEL,
      databaseUrl: parsed.data.DATABASE_URL,
      dbPoolMax: parsed.data.DB_POOL_MAX,
    },
  };
}

export const APP_VERSION = '0.0.0';

/**
 * POST /food/estimate logs the midpoint of each total's low-high range plus this fraction of it
 * (0.1 = 10%), for calories and every macro.
 */
export const AI_ESTIMATE_MARGIN = 0.1;

/** The User-Agent Open Food Facts asks every client to send. */
export function openFoodFactsUserAgent(contact: string): string {
  return contact === '' ? `Overload/${APP_VERSION}` : `Overload/${APP_VERSION} (${contact})`;
}

/** One message per problem, naming the variable but never including its value. */
function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const name = issue.path[0];
    const label = typeof name === 'string' ? name : 'config';
    const message =
      issue.code === 'invalid_type' && issue.input === undefined ? 'is required' : issue.message;
    return `${label} ${message}`;
  });
}

export type ConfigResult = { ok: true; config: Config } | { ok: false; errors: string[] };

/**
 * Parse and validate configuration from an environment object.
 * Error messages name the variable and the problem but never include the value.
 */
export function loadConfig(env: Record<string, string | undefined>): ConfigResult {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) return { ok: false, errors: describeIssues(parsed.error) };

  const data = parsed.data;
  return {
    ok: true,
    config: {
      nodeEnv: data.NODE_ENV,
      port: data.PORT,
      logLevel: data.LOG_LEVEL,
      databaseUrl: data.DATABASE_URL,
      corsOrigins: data.CORS_ORIGINS,
      rateLimit: { windowMs: data.RATE_LIMIT_WINDOW_MS, max: data.RATE_LIMIT_MAX },
      trustProxy: data.TRUST_PROXY,
      jwt: {
        secret: new Uint8Array(data.JWT_SECRET),
        issuer: data.JWT_ISSUER,
        audience: data.JWT_AUDIENCE,
      },
      dbPoolMax: data.DB_POOL_MAX,
      authRateLimit: {
        windowMs: data.AUTH_RATE_LIMIT_WINDOW_MS,
        ipMax: data.AUTH_RATE_LIMIT_IP_MAX,
        emailMax: data.AUTH_RATE_LIMIT_EMAIL_MAX,
      },
      ai: {
        apiKey: data.OPENAI_API_KEY,
        model: data.OPENAI_MODEL,
        timeoutMs: data.AI_TIMEOUT_MS,
        rateLimit: { windowMs: data.AI_RATE_LIMIT_WINDOW_MS, max: data.AI_RATE_LIMIT_MAX },
        dailyCap: data.AI_DAILY_REQUEST_CAP,
      },
      exportDailyLimit: data.EXPORT_DAILY_LIMIT,
      openFoodFacts: {
        userAgent: openFoodFactsUserAgent(data.OPEN_FOOD_FACTS_CONTACT),
        timeoutMs: data.OPEN_FOOD_FACTS_TIMEOUT_MS,
      },
    },
  };
}
