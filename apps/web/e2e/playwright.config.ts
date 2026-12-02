import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import { DEVICES } from './devices';
import {
  CACHED_TIMES,
  E2E_NOW,
  SIGNED_IN_NAME,
  STUB_CACHED_PORT,
  STUB_DOWN_PORT,
  STUB_LIVE_PORT,
  STUB_PORT,
  STUB_SLOW_PORT,
  STUB_USER_PORT,
  STRIPE_E2E,
  STUB_USER_URL,
  stubBunny,
  WEB_CACHED_PORT,
  WEB_DOWN_PORT,
  WEB_LIMITED_PORT,
  WEB_LIVE_PORT,
  WEB_PORT,
  WEB_SIGNED_IN_PORT,
  WEB_SLOW_PORT,
} from './servers';

// `pnpm nx e2e web`: the built standalone server (apps/web/dist, from `prune`) against a stub
// api-public-read (and, for the signed-in server's browser, a stub api-user), across the device
// matrix in light and dark. Screenshots land in
// test-output/e2e/screenshots (CI uploads them). More copies of the server cover Go live
// (indexing on), api-public-read down, api-public-read slow to give site videos, a
// signed-in visitor and saved pages (servers.ts). Nothing
// is loaded over the internet: the real Clerk is checked on dev (apps/dev-seed/behavioural).
const root = `${resolve(__dirname, '../../..')}/`;
// Chromium in CI. Locally, E2E_BROWSER=firefox runs the same suite in Firefox (no WebKit: Joel,
// no Safari testing). Firefox can't emulate a phone's browser (isMobile), only its screen and touch.
const firefox = process.env['E2E_BROWSER'] === 'firefox';

export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  outputDir: `${root}test-output/e2e/results`,
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  // The same everywhere: no retry to hide a flaky test, and as many workers locally as on
  // a 4-vCPU CI runner.
  retries: 0,
  workers: 4,
  // Waits are for a condition, never a fixed time; these are only the ceilings. Some of what
  // the tests wait for appears only once the page's JavaScript has run (the error page, the
  // account panel): 6 to 9 s under a 20x CPU throttle, past Playwright's 5 s default (Codex
  // review of #72, round 3). A passing test takes no longer for them.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['json', { outputFile: `${root}test-output/e2e/results.json` }],
    // Splits `--shard` runs evenly (CI's shards); nothing otherwise.
    ['./shard-balance.ts'],
    // CI runs the suite in shards (ci.yml); their blob reports merge into one HTML report.
    ...(process.env['CI']
      ? ([['blob', { outputDir: `${root}test-output/e2e/blob` }]] as const)
      : []),
  ],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    browserName: firefox ? 'firefox' : 'chromium',
    trace: 'retain-on-failure',
  },
  projects: DEVICES.map((d) => ({
    name: d.name,
    use: {
      viewport: { width: d.width, height: d.height },
      ...(firefox ? {} : { isMobile: d.mobile }),
      hasTouch: d.mobile,
      deviceScaleFactor: d.scale,
    },
  })),
  webServer: [
    {
      command: `node ${root}apps/web/e2e/stub-api.mjs`,
      url: `http://127.0.0.1:${STUB_PORT}/health`,
      env: {
        STUB_PORT: String(STUB_PORT),
        STUB_LIVE_PORT: String(STUB_LIVE_PORT),
        STUB_DOWN_PORT: String(STUB_DOWN_PORT),
        STUB_SLOW_PORT: String(STUB_SLOW_PORT),
        STUB_CACHED_PORT: String(STUB_CACHED_PORT),
      },
      reuseExistingServer: false,
    },
    {
      command: `node ${root}apps/web/e2e/stub-api-user.mjs`,
      url: `${STUB_USER_URL}/health`,
      env: {
        STUB_USER_PORT: String(STUB_USER_PORT),
        // Hearts' cards come from the stub api-public-read, as api-user reads published stories.
        STUB_PUBLIC_URL: `http://127.0.0.1:${STUB_PORT}`,
        // CORS: only the signed-in server's origin, as OpenTofu allows only web's.
        STUB_USER_ORIGINS: `http://localhost:${WEB_SIGNED_IN_PORT}`,
      },
      reuseExistingServer: false,
    },
    // A stand-in for Clerk's "Sign in" on every server: no test waits for Clerk over the
    // network.
    web(WEB_PORT, STUB_PORT, { E2E_FIXTURES: 'true' }),
    web(WEB_LIVE_PORT, STUB_LIVE_PORT, {
      INDEXING: 'allow',
      E2E_FIXTURES: 'true',
      // Giving open (donate.e2e.ts); dev's server keeps the placeholder.
      STRIPE_PUBLISHABLE_KEY: STRIPE_E2E.publishableKey,
      STRIPE_DONATE_ONE_OFF_BUTTON_ID: STRIPE_E2E.oneOffButtonId,
      STRIPE_DONATE_MONTHLY_BUTTON_ID: STRIPE_E2E.monthlyButtonId,
      STRIPE_DONOR_PORTAL_URL: STRIPE_E2E.donorPortalUrl,
    }),
    web(WEB_DOWN_PORT, STUB_DOWN_PORT, { E2E_FIXTURES: 'true' }),
    web(WEB_SLOW_PORT, STUB_SLOW_PORT, { E2E_FIXTURES: 'true' }),
    // Keeps saved pages (page-cache.e2e.ts): production's column, with test times for home, About and
    // Stories.
    web(WEB_CACHED_PORT, STUB_CACHED_PORT, {
      E2E_FIXTURES: 'true',
      SITE_ENVIRONMENT: 'prod',
      E2E_PAGE_CACHE: JSON.stringify(CACHED_TIMES),
    }),
    // Rate limits on (rate-limits.e2e.ts): K_SERVICE as Cloud Run sets it, and listening on
    // every address, as the image does (HOSTNAME=0.0.0.0): the proxy's rewrite to the crash page
    // stays inside the site only when HOSTNAME isn't a 127.x address, which Next's proxy calls
    // "localhost".
    web(WEB_LIMITED_PORT, STUB_PORT, {
      E2E_FIXTURES: 'true',
      K_SERVICE: 'web',
      HOSTNAME: '0.0.0.0',
    }),
    // Signed in: E2E_FIXTURES makes the header show this name instead of Clerk's control, so no
    // Clerk session or secret is needed. Its browser calls the stub api-user.
    web(WEB_SIGNED_IN_PORT, STUB_PORT, {
      E2E_FIXTURES: 'true',
      E2E_SIGNED_IN_NAME: SIGNED_IN_NAME,
      API_USER_URL: STUB_USER_URL,
      // The stub api-user also answers api-admin's legal document routes (stub-api-user.mjs).
      API_ADMIN_URL: STUB_USER_URL,
      // Only the monthly Buy Button (donate.e2e.ts): the One-off option is hidden. The portal
      // link shows on My profile (profile.e2e.ts).
      STRIPE_PUBLISHABLE_KEY: STRIPE_E2E.publishableKey,
      STRIPE_DONATE_MONTHLY_BUTTON_ID: STRIPE_E2E.monthlyButtonId,
      STRIPE_DONOR_PORTAL_URL: STRIPE_E2E.donorPortalUrl,
    }),
  ],
});

function web(port: number, stubPort: number, env: Record<string, string>) {
  return {
    command: `node ${root}apps/web/dist/apps/web/server.js`,
    url: `http://localhost:${port}/health`,
    env: {
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      API_PUBLIC_READ_URL: `http://127.0.0.1:${stubPort}`,
      // No INDEXING unless given: noindex, as in dev.
      SITE_URL: `http://localhost:${port}`,
      // The pinned clock for the NEW badge (servers.ts); read only with E2E_FIXTURES.
      E2E_NOW,
      // The page policy's Bunny addresses (HDR-3): the stub api-public-read plays the part of
      // Bunny's player and picture hosts, and the stub api-user that of its upload hosts.
      ...stubBunny(STUB_PORT),
      // Dev's column of page-cache.config.ts, as on dev: tests that change stories and reload
      // never see a saved copy. Only the page-cache server changes it.
      SITE_ENVIRONMENT: 'dev',
      ...env,
    },
    reuseExistingServer: false,
  };
}
