import { defineConfig } from 'vitest/config';

export default defineConfig({
  ssr: {
    resolve: {
      conditions: ['@overload/source'],
    },
  },
  test: {
    include: ['test/integration/**/*.int.test.ts'],
    // Starts one migrated Postgres container shared by all integration tests.
    globalSetup: ['test/integration/global-setup.ts'],
    // Pulling and starting a container can take a while on a cold CI runner.
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // Files share one database (isolated by user); run them one at a time to keep it simple.
    fileParallelism: false,
  },
});
