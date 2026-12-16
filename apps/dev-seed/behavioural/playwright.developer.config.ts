import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import { WEB_URL } from './playwright.config';

// Tests a developer runs against dev with their own gcloud ADC, because they read keys only
// developers (and the services) may read: `pnpm nx run dev-seed:upload-spike`. Not part of CI's
// "Dev behavioural tests" (playwright.config.ts), whose test job may read only the staff test
// accounts' addresses.
// story-transcript.developer.ts also needs a worker with transcription on (the Pi); run it alone
// with `pnpm nx run dev-seed:upload-spike story-transcript`.
const root = `${resolve(__dirname, '../../..')}/`;

export default defineConfig({
  testDir: '.',
  testMatch: '*.developer.ts',
  outputDir: `${root}test-output/behavioural-developer/results`,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  timeout: 60_000,
  // After the full caption test's hour of waiting, dev's services start from cold: api-admin took
  // 7 s on 16 December 2026, longer than Playwright's own 5 s.
  expect: { timeout: 30_000 },
  workers: 2,
  reporter: [['list'], ['./drop-page-snapshots.ts']],
  use: {
    baseURL: WEB_URL,
    browserName: 'chromium',
    trace: 'off', // a trace would record the signed links and the staff test account's address
    // Each click, page load or wait for a response stops within a minute, so a stalled step
    // (seen once in sign-in) fails there, not at a long test's overall limit.
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
  },
});
