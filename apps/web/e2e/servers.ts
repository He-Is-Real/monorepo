// The e2e servers (playwright.config.ts starts them): the built site seven times over, each
// against a port of the stub api-public-read (stub-api.mjs), and the stub api-user
// (stub-api-user.mjs) the signed-in one calls from the browser. E2E_PORT_BASE moves them all,
// so two checkouts can run the suite at once (default 4300).
const base = Number(process.env['E2E_PORT_BASE'] ?? 4300);

export const STUB_PORT = base + 10;
export const STUB_LIVE_PORT = base + 11;
export const STUB_DOWN_PORT = base + 12;
export const STUB_SLOW_PORT = base + 14;
export const STUB_CACHED_PORT = base + 15;
export const STUB_SLOW_URL = `http://127.0.0.1:${STUB_SLOW_PORT}`;
export const STUB_URL = `http://127.0.0.1:${STUB_PORT}`;
/** The stub api-user (stub-api-user.mjs), for the signed-in server's browser calls. */
export const STUB_USER_PORT = base + 13;
export const STUB_USER_URL = `http://127.0.0.1:${STUB_USER_PORT}`;
/** The fixtures' signed-in person (account-control.tsx, E2E_FIXTURE_USER_ID). */
export const E2E_FIXTURE_USER_ID = 'user_e2efixture';
/**
 * A fixture token as the browser's fixture makes it (account-control.tsx): unsigned, its payload
 * the person (`sub`) and an optional session, so each test's hearts stay its own at the stub.
 */
export const fixtureToken = (session = '', sub = E2E_FIXTURE_USER_ID) =>
  `e2e.${Buffer.from(JSON.stringify({ sub, session })).toString('base64url')}.fixture`;

/** Dev as it is: indexing off, the E2E_FIXTURES stand-in for Clerk. Every suite's baseURL. */
export const WEB_PORT = base;
/** Go live: INDEXING=allow (indexing.e2e.ts) and Stripe's Buy Buttons (donate.e2e.ts). */
export const WEB_LIVE_PORT = base + 1;
export const WEB_LIVE_URL = `http://localhost:${WEB_LIVE_PORT}`;
/** api-public-read down: every API request answers 503. */
export const WEB_DOWN_PORT = base + 2;
export const WEB_DOWN_URL = `http://localhost:${WEB_DOWN_PORT}`;
/**
 * Keeps saved pages (page-cache.e2e.ts): production's column with test times (E2E_PAGE_CACHE).
 * Every other server runs with dev's column, as dev does: story pages aren't kept there.
 */
export const WEB_CACHED_PORT = base + 5;
export const WEB_CACHED_URL = `http://localhost:${WEB_CACHED_PORT}`;
/** Its stub port's test hooks. */
export const STUB_CACHED_URL = `http://127.0.0.1:${STUB_CACHED_PORT}`;
/** The times it keeps them for, in seconds: long enough to see a copy kept, short enough to see one go. */
export const CACHED_TIMES = {
  '/': 3600,
  '/stories': 1,
  '/about': 3600,
  // Every page's header reads the privacy notice too, so its saved read goes quickly.
  '/privacy': 1,
  '/terms': 3600,
  '/terms/versions/[number]': 3600,
};
/** api-public-read slow to give site videos their links (site-videos.e2e.ts). */
export const WEB_SLOW_PORT = base + 4;
export const WEB_SLOW_URL = `http://localhost:${WEB_SLOW_PORT}`;
/**
 * Signed in (header.e2e.ts, account.e2e.ts): E2E_FIXTURES shows this name instead of Clerk's
 * control, and the browser calls the stub api-user's account bootstrap with the fixture token.
 */
export const WEB_SIGNED_IN_PORT = base + 3;
export const WEB_SIGNED_IN_URL = `http://localhost:${WEB_SIGNED_IN_PORT}`;
/**
 * Rate limits on (rate-limits.e2e.ts): `K_SERVICE` set, as Cloud Run sets it, so this one
 * server counts visitors; every other server leaves limits off, so the suite's many
 * requests from one address never trip them. Its clock is E2E_NOW, which stands still.
 */
export const WEB_LIMITED_PORT = base + 6;
export const WEB_LIMITED_URL = `http://localhost:${WEB_LIMITED_PORT}`;
/**
 * Deployed without log keys (startup.e2e.ts): started by the test itself, never by
 * playwright.config.ts, because it must not start.
 */
export const WEB_NO_KEYS_PORT = base + 7;
/**
 * Keeps only the privacy notice, for an hour (page-cache.e2e.ts): started by that test itself
 * against the page-cache server's stub port, so no other visit has kept a copy before it.
 */
export const WEB_PRIVACY_KEPT_PORT = base + 9;
/** Its request events read from stdout (request-events.e2e.ts): started by the test itself. */
export const WEB_EVENTS_PORT = base + 8;
/**
 * Its own stub api-public-read (request-events.e2e.ts), started by the test: ports base + 16 to
 * base + 20, so holding a site video there never touches another test's stub. The server reads
 * its slow port (base + 20).
 */
export const STUB_EVENTS_BASE = base + 16;
/** 40 characters: long names must truncate before anything in the header wraps. */
export const SIGNED_IN_NAME = 'Bartholomew Montgomery-Fitzwilliam Smith';

/**
 * Every e2e server's clock for "new" (E2E_NOW, read only with E2E_FIXTURES: a card says
 * NEW for its story's first 7 days), so the badge is the same locally and in CI, whatever the
 * date. The stub's `theme=new_test` stories are dated around it.
 */
export const E2E_NOW = '2026-10-25T12:00:00Z';

/**
 * Stripe's Buy Buttons on the Go live server (donate.e2e.ts). Made-up but well-formed values: the
 * tests answer js.stripe.com themselves, so nothing reaches Stripe.
 */
export const STRIPE_E2E = {
  publishableKey: 'pk_test_e2e0000000000000000',
  oneOffButtonId: 'buy_btn_e2eOneOff',
  monthlyButtonId: 'buy_btn_e2eMonthly',
  donorPortalUrl: 'https://billing.stripe.com/p/login/test_e2ePortal',
};

/**
 * A web server's Bunny addresses for the page policy (HDR-3). The stub api-public-read at
 * `mediaPort` plays Bunny's player and Stream's picture host; the stub api-user plays our images
 * zone, both its upload host and the host its pictures are shown from.
 */
export function stubBunny(mediaPort: number): Record<string, string> {
  const media = `http://127.0.0.1:${mediaPort}`;
  return {
    BUNNY_STREAM_CDN_URL: media,
    BUNNY_IMAGES_CDN_URL: STUB_USER_URL,
    BUNNY_STORAGE_URL: STUB_USER_URL,
    E2E_BUNNY_PLAYER_URL: media,
  };
}
