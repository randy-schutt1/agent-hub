import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
      // 'server-only' throws outside a React Server Components build; tests run server code directly.
      'server-only': path.resolve(import.meta.dirname, 'tests/empty.ts'),
    },
  },
  test: { environment: 'node', testTimeout: 30_000, pool: 'forks' },
});
