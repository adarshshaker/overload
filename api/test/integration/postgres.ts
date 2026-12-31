import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

/** Same image as docker-compose.yml. Keep the two in sync. */
export const POSTGRES_IMAGE = 'pgvector/pgvector:1.0.0-pg16-bookworm';

export function startPostgres(): Promise<StartedPostgreSqlContainer> {
  return new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase('overload_test')
    .withUsername('overload')
    .withPassword('overload-test')
    .start();
}
