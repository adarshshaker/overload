/**
 * Usage: pnpm --filter @overload/api db:seed [--background-users N]
 * Creates the demo user (demo@overload.test) with 12 weeks of data. Development only.
 * Requires DATABASE_URL and SEED_DEMO_PASSWORD; refuses to run with NODE_ENV=production.
 */
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { createPool } from '../db.js';
import { createLogger } from '../logger.js';
import { DEMO_EMAIL, seedDemo } from './seed.js';

const env = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    SEED_DEMO_PASSWORD: z.string().min(12),
  })
  .safeParse(process.env);
if (!env.success) {
  process.stderr.write(
    'Seed needs DATABASE_URL and SEED_DEMO_PASSWORD (at least 12 characters); see .env.example\n',
  );
  process.exit(1);
}
if (env.data.NODE_ENV === 'production') {
  process.stderr.write('Refusing to seed demo data with NODE_ENV=production\n');
  process.exit(1);
}

const { values } = parseArgs({ options: { 'background-users': { type: 'string', default: '0' } } });
const backgroundUsers = z.coerce
  .number()
  .int()
  .min(0)
  .max(5000)
  .safeParse(values['background-users']);
if (!backgroundUsers.success) {
  process.stderr.write('--background-users must be an integer from 0 to 5000\n');
  process.exit(1);
}

const logger = createLogger({ logLevel: 'warn', nodeEnv: 'development' });
const pool = createPool({ databaseUrl: env.data.DATABASE_URL }, logger);
try {
  const summary = await seedDemo(pool, {
    password: env.data.SEED_DEMO_PASSWORD,
    backgroundUsers: backgroundUsers.data,
  });
  await pool.query('ANALYZE');
  process.stdout.write(
    `Seeded ${DEMO_EMAIL}: ${summary.firstDate} to ${summary.lastDate}, ` +
      `${String(summary.workouts)} workouts, ${String(summary.sets)} sets (${String(summary.prSets)} PRs), ` +
      `${String(summary.foodLogs)} food logs, ${String(summary.backgroundUsers)} background users\n`,
  );
} catch (err) {
  process.stderr.write(`Seed failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
