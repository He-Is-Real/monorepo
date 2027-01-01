import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/libs/rating-queue',
  test: {
    name: 'rating-queue',
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
