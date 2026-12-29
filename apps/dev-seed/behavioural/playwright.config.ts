import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

// "Dev behavioural tests": the deployed dev site and APIs, right after a reset to
// the dummy dataset (.github/workflows/dev-behavioural-tests.yml). Run locally against dev with
// `pnpm nx run dev-seed:behavioural` (reset first: the tests expect exactly the dataset).
// The staff tests read the staff test accounts' addresses with your gcloud ADC.
// DEV_WEB_URL, DEV_API_URL (api-public-read), DEV_API_USER_URL and DEV_API_ADMIN_URL override
// the dev URLs.
const root = `${resolve(__dirname, '../../..')}/`;

export const WEB_URL =
  process.env['DEV_WEB_URL'] ?? 'https://web-jbxp6odnsa-nw.a.run.app';
export const API_URL =
  process.env['DEV_API_URL'] ??
  'https://api-public-read-jbxp6odnsa-nw.a.run.app';
export const API_USER_URL =
  process.env['DEV_API_USER_URL'] ?? 'https://api-user-jbxp6odnsa-nw.a.run.app';
export const API_ADMIN_URL =
  process.env['DEV_API_ADMIN_URL'] ??
  'https://api-admin-jbxp6odnsa-nw.a.run.app';

/** Tests signed in as staff. */
const STAFF_TESTS = 'moderation.behaviour.ts';

export default defineConfig({
  testDir: '.',
  outputDir: `${root}test-output/behavioural/results`,
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  // Cloud Run scales to zero: warm-up.ts wakes every service first, so no test retries.
  globalSetup: './warm-up.ts',
  retries: 0,
  timeout: 60_000,
  // Over the internet: Clerk's sign-in box has taken longer than Playwright's 5 s to appear.
  expect: { timeout: 15_000 },
  workers: 4,
  reporter: [['list'], ['./drop-page-snapshots.ts']],
  use: {
    baseURL: WEB_URL,
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'site',
      testMatch: '*.behaviour.ts',
      testIgnore: STAFF_TESTS,
      // Runs after these tests, also when one of them failed (`dependencies` would skip it).
      teardown: 'staff',
    },
    {
      // After every other test, since it publishes a story for a few seconds and they expect exactly
      // the dataset. Nothing is recorded: a staff page or its requests can hold the staff test
      // account's address (staff-session.ts), and CI's logs are public.
      name: 'staff',
      testMatch: STAFF_TESTS,
      use: {
        trace: 'off',
        screenshot: 'off',
        video: 'off',
        actionTimeout: 30_000,
        // A page that never loads fails its step, with time left to take the story down again.
        navigationTimeout: 30_000,
      },
    },
  ],
});
