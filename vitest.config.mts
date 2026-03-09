import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: [
      'packages/shared/src/**/*.test.ts',
      'apps/execution-worker/src/**/*.test.ts',
      'apps/api/src/**/*.test.ts',
    ],
    exclude: ['**/*.integration.test.ts'],
  },
});

