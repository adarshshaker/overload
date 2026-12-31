/**
 * Usage: pnpm --filter @overload/api db:migrate [up|down] [count|all]
 * Reads DATABASE_URL (and EMBEDDING_DIMENSIONS for the pgvector migration) from the environment.
 */
import { z } from 'zod';

import { migrate } from './migrate.js';

const env = z
  .object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }) })
  .safeParse(process.env);
if (!env.success) {
  process.stderr.write('DATABASE_URL is missing or not a postgres:// URL (see .env.example)\n');
  process.exit(1);
}

const [directionArg = 'up', countArg] = process.argv.slice(2);
const args = z
  .object({
    direction: z.enum(['up', 'down']),
    count: z.union([z.literal('all'), z.coerce.number().int().positive()]).optional(),
  })
  .safeParse({ direction: directionArg, count: countArg });
if (!args.success) {
  process.stderr.write('Usage: db:migrate [up|down] [count|all]\n');
  process.exit(1);
}

const { direction, count } = args.data;
try {
  const ran = await migrate({
    databaseUrl: env.data.DATABASE_URL,
    direction,
    count: count === 'all' ? Infinity : count,
    verbose: true,
  });
  process.stdout.write(`${direction}: ${String(ran.length)} migration(s) applied\n`);
} catch (err) {
  process.stderr.write(`Migration failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
