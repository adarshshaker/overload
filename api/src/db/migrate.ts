import { fileURLToPath } from 'node:url';

import { runner } from 'node-pg-migrate';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export interface MigrateOptions {
  databaseUrl: string;
  direction: 'up' | 'down';
  /** Number of migrations to apply. Default: all for up, one for down. */
  count?: number | undefined;
  /** Log migration progress, including the SQL. Default: silent. */
  verbose?: boolean;
}

/** Applies migrations from api/migrations. Each migration runs in its own transaction. */
/** Returns the names of the migrations that ran. */
export async function migrate({
  databaseUrl,
  direction,
  count,
  verbose = false,
}: MigrateOptions): Promise<string[]> {
  const ran = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count: count ?? (direction === 'up' ? Infinity : 1),
    migrationsTable: 'pgmigrations',
    checkOrder: true,
    verbose,
    log: verbose
      ? (msg: string) => {
          process.stdout.write(`${msg}\n`);
        }
      : () => undefined,
  });
  return ran.map((migration) => migration.name);
}
