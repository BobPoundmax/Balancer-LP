import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname);

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: [
      'apps/api/src/**/*.integration.test.ts',
      'apps/execution-worker/src/**/*.integration.test.ts',
    ],
    testTimeout: 30_000,
    hookTimeout: 15_000,
    setupFiles: [path.join(root, 'scripts', 'integration-env.mts')],
  },
});
