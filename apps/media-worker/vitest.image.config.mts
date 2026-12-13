import { defineConfig } from 'vitest/config';

// The worker image's own checks (image/*.image-spec.ts) against a built image named by
// MEDIA_WORKER_IMAGE; skipped without it. CI runs them on both processors after building the
// image (.github/workflows/worker-os.yml); `pnpm nx run media-worker:image-test` by hand. Needs
// Podman.
export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/media-worker-image',
  test: {
    name: 'media-worker-image',
    globals: true,
    environment: 'node',
    include: ['image/**/*.image-spec.ts'],
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
});
