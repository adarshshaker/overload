import { defineConfig } from 'vitest/config';

export default defineConfig({
  ssr: {
    resolve: {
      conditions: ['@overload/source'],
    },
  },
  test: {
    include: ['test/integration/**/*.int.test.ts'],
    // Pulling and starting a container can take a while on a cold CI runner.
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // Each file starts its own container; keep them sequential to limit resource use.
    fileParallelism: false,
  },
});
