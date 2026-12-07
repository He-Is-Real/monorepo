import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/worker-enrol',
  test: {
    name: 'worker-enrol',
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
