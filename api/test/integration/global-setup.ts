import type { TestProject } from 'vitest/node';

import { migrate } from '../../src/db/migrate.js';
import { startPostgres } from './postgres.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /**
     * A migrated database shared by the integration tests. Tests isolate by creating their own
     * users. The role is a superuser, so tests may also create scratch databases.
     */
    databaseUrl: string;
  }
}

/** Starts one pgvector Postgres for the whole run and applies every migration once. */
export default async function setup(project: TestProject) {
  const container = await startPostgres();
  const databaseUrl = container.getConnectionUri();
  await migrate({ databaseUrl, direction: 'up' });

  project.provide('databaseUrl', databaseUrl);

  return async () => {
    await container.stop();
  };
}
