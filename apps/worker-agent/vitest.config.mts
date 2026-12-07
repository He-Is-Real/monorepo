import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/worker-agent',
  test: {
    name: 'worker-agent',
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
