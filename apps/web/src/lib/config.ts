// Configuration read at request time from the environment that
// Terraform sets on the Cloud Run service (never baked into the image).
//
// web server-renders from api-public-read only. It never calls api-user
// or api-admin, and holds no database access or user tokens. Its one secret is
// the website key for api-public-read's rate limits (websiteKey below).
// api-user's address (apiUserUrl) is only handed to the browser, which calls it
// itself.

import { writeLog } from '@heisreal/logging';

export function apiPublicReadUrl(): string {
  const url = process.env['API_PUBLIC_READ_URL'];
  if (!url) {
    throw new Error(
      'API_PUBLIC_READ_URL is not set (the api-public-read base URL)',
    );
  }
  return url.replace(/\/+$/, '');
}

/** The header web's server sends the website key in (libs/http `WEBSITE_KEY_HEADER`). */
export const WEBSITE_KEY_HEADER = 'x-website-key';

/**
 * The website key (Joel 2026-11-21), sent with web's server calls to api-public-read so
 * they share the website's one large allowance there instead of being counted as one address.
 * Cloud Run puts it in `WEBSITE_KEY` from Secret Manager (OpenTofu: `website-key`); it is never
 * logged or sent anywhere else. Unset (local runs, e2e) = '' (an ordinary caller).
 */
export function websiteKey(): string {
  return process.env['WEBSITE_KEY']?.trim() ?? '';
}

/**
 * The Clerk instance's publishable key (public), or undefined when it isn't set: the site
 * then shows no sign-in control. Clerk itself runs in the browser only.
 */
export function clerkPublishableKey(): string | undefined {
  const key = process.env['CLERK_PUBLISHABLE_KEY']?.trim();
  if (!key) return undefined;
  if (!/^pk_(test|live)_[A-Za-z0-9]+$/.test(key)) {
    throw new Error(
      'CLERK_PUBLISHABLE_KEY is not a Clerk publishable key (pk_test_… or pk_live_…)',
    );
  }
  return key;
}

/**
 * Whether search engines are told not to index this deployment (`X-Robots-Tag` and a robots
 * meta tag). Fails closed: it's noindex unless indexing is explicitly allowed (see
 * `indexingAllowed`). The old `ROBOTS_NOINDEX` variable is no longer read.
 */
export function robotsNoindex(): boolean {
  return !indexingAllowed();
}

// A DNS name: labels of letters, digits and inner hyphens, ending in a top-level label that
// starts with a letter (so no numeric-only hosts). OpenTofu's `web_site_url` validation uses
// the same rule (https only, no port), so anything it accepts is accepted here.
const DNS_NAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function validOrigin(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.origin !== raw) return false; // a path, query, credentials, or a normalised host
  const host = url.hostname;
  return (
    host.length <= 253 &&
    (DNS_NAME.test(host) || IPV4.test(host) || host === 'localhost')
  );
}

/**
 * The site's public origin (`SITE_URL`, set by OpenTofu: `web_site_url`), without a trailing
 * slash, or undefined when unset. Canonical URLs, Open Graph, JSON-LD, robots.txt and the
 * sitemap are built from it; it never comes from the visitor's request. A malformed value
 * is logged and treated as unset (no absolute URLs, no indexing), so it can't take pages down.
 */
export function siteUrl(): string | undefined {
  const raw = process.env['SITE_URL']?.trim().replace(/\/+$/, '');
  if (!raw) return undefined;
  if (validOrigin(raw)) return raw;
  writeLog(
    'ERROR',
    'SITE_URL is not an http(s) origin without a path (e.g. https://www.heisreal.today); ignoring it',
  );
  return undefined;
}

/**
 * Whether search engines are invited in: no noindex, robots.txt allows crawling and lists the
 * sitemap, and /sitemap.xml exists. An explicit opt-in: `INDEXING=allow` exactly (OpenTofu:
 * `web_indexing`, refused in dev) and a valid site URL. Anything else, including a missing
 * or misspelled value, keeps the site out of search engines.
 */
export function indexingAllowed(): boolean {
  return process.env['INDEXING'] === 'allow' && siteUrl() !== undefined;
}

/**
 * api-admin's origin (`API_ADMIN_URL`, set by OpenTofu), for staff pages' own calls from the
 * browser with the person's Clerk token, through the same client as api-user's. Like
 * `apiUserUrl()`: https, or http for localhost only; otherwise undefined.
 */
export function apiAdminUrl(): string | undefined {
  return browserOrigin('API_ADMIN_URL');
}

/**
 * api-user's origin (`API_USER_URL`, set by OpenTofu), for the browser's own calls with the
 * person's Clerk token. web's server never calls it: it only hands the address
 * to client components. https, or http for localhost only (local and e2e), since the token
 * travels with every call. Unset or malformed = undefined: the signed-in parts that need
 * api-user stay empty, and nothing else changes.
 */
export function apiUserUrl(): string | undefined {
  return browserOrigin('API_USER_URL');
}

/**
 * An origin the browser itself talks to, from the variable `name`: https, or http for localhost
 * only (local runs and e2e). Unset = undefined; malformed = logged and undefined.
 */
function browserOrigin(name: string): string | undefined {
  const raw = process.env[name]?.trim().replace(/\/+$/, '');
  if (!raw) return undefined;
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(raw);
  if (validOrigin(raw) && (raw.startsWith('https://') || local)) return raw;
  writeLog(
    'ERROR',
    `${name} is not an https origin without a path (http only for localhost); ignoring it`,
  );
  return undefined;
}

/**
 * The Clerk instance's own address (its Frontend API host, which serves Clerk's browser script
 * and answers its calls), read from the publishable key: the part after `pk_test_`/`pk_live_`
 * is that host and a `$`, in base64. Undefined when no key is set. Never throws: the page
 * policy is on every answer (/health included), so a malformed key or one holding no host is
 * logged once and leaves Clerk out of the policy, as when no key is set.
 */
export function clerkFrontendHost(): string | undefined {
  const raw = process.env['CLERK_PUBLISHABLE_KEY']?.trim();
  if (!raw) return undefined;
  const key = /^pk_(test|live)_([A-Za-z0-9+/=]+)$/.exec(raw);
  let decoded = '';
  try {
    if (key) decoded = atob(key[2]);
  } catch {
    decoded = '';
  }
  const host = decoded.replace(/\$$/, '');
  if (decoded.endsWith('$') && DNS_NAME.test(host)) return host;
  writeLog(
    'ERROR',
    'CLERK_PUBLISHABLE_KEY is not a Clerk publishable key holding its address; the page policy leaves Clerk out',
  );
  return undefined;
}

/** Bunny's player, where every story and site video plays (its frames). */
const BUNNY_PLAYER = 'https://player.mediadelivery.net';

export interface BunnyOrigins {
  /** The player's frames. */
  player: string;
  /** The two picture hosts (Stream's and our images zone), where set. */
  pictures: string[];
  /** The images storage zone's S3 host, if set: the share page uploads pictures to it, and the review page shows them from it. */
  storage: string | undefined;
}

/**
 * The Bunny addresses the browser loads from, for the page policy (proxy.ts), set by OpenTofu
 * per environment: `BUNNY_STREAM_CDN_URL` and `BUNNY_IMAGES_CDN_URL` (pictures) and
 * `BUNNY_STORAGE_URL` (picture uploads, and the review page's pictures). Each is an origin as for `apiUserUrl()`. e2e only
 * (`E2E_FIXTURES=true`): `E2E_BUNNY_PLAYER_URL` puts the stub's player in place of Bunny's.
 */
export function bunnyOrigins(): BunnyOrigins {
  const pictures = [
    browserOrigin('BUNNY_STREAM_CDN_URL'),
    browserOrigin('BUNNY_IMAGES_CDN_URL'),
  ].filter((o): o is string => !!o);
  const stubPlayer = e2eFixtures()
    ? browserOrigin('E2E_BUNNY_PLAYER_URL')
    : undefined;
  return {
    player: stubPlayer ?? BUNNY_PLAYER,
    pictures,
    storage: browserOrigin('BUNNY_STORAGE_URL'),
  };
}

/**
 * e2e only (`E2E_FIXTURES=true`; OpenTofu never sets it, so deployed sites always use Clerk):
 * the header shows a stand-in for Clerk's control, signed out ("Sign in") or signed in as
 * `E2E_SIGNED_IN_NAME`, so the device matrix never waits for Clerk over the network.
 */
export function e2eFixtures(): boolean {
  return process.env['E2E_FIXTURES'] === 'true';
}

/** e2e only: the signed-in name the header fixture shows (`e2eFixtures()` must be on). */
export function e2eSignedInName(): string | undefined {
  if (process.env['E2E_FIXTURES'] !== 'true') return undefined;
  const name = process.env['E2E_SIGNED_IN_NAME']?.trim();
  return name ? name : undefined;
}

/**
 * The time web's server judges "new" against (a card says NEW for its story's first 7
 * days): now, or in e2e only (`E2E_FIXTURES=true`) the fixed `E2E_NOW`, so the 7-day boundary
 * is tested against a pinned clock, the same locally and in CI.
 */
export function serverNow(): number {
  if (process.env['E2E_FIXTURES'] === 'true') {
    const pinned = Date.parse(process.env['E2E_NOW'] ?? '');
    if (Number.isFinite(pinned)) return pinned;
  }
  return Date.now();
}

export interface StripeDonations {
  publishableKey: string;
  /** Each Buy Button, or undefined when it isn't configured (its option is hidden). */
  oneOffButtonId: string | undefined;
  monthlyButtonId: string | undefined;
  /** Stripe's donor portal login page, where monthly donors change or stop their gift. */
  donorPortalUrl: string | undefined;
}

/**
 * Stripe's Buy Buttons on /donate (Joel, 2026-10-29), set by OpenTofu (`web_donations`): the
 * publishable key and the one-off and monthly buttons' IDs, all public by design, plus the donor
 * portal's login page. Each button is optional; undefined (the page's placeholder) unless the key
 * and at least one button are set and well formed. Malformed values are logged and left out, so
 * the page never shows a broken button.
 */
export function stripeDonations(): StripeDonations | undefined {
  const read = (name: string) => process.env[name]?.trim() ?? '';
  const valid = (name: string, pattern: RegExp, what: string) => {
    const value = read(name);
    if (!value) return undefined;
    if (pattern.test(value)) return value;
    writeLog('ERROR', `${name} is not ${what}; ignoring it`);
    return undefined;
  };
  const publishableKey = valid(
    'STRIPE_PUBLISHABLE_KEY',
    /^pk_(test|live)_[A-Za-z0-9]+$/,
    'a Stripe publishable key (pk_…)',
  );
  const button = /^buy_btn_[A-Za-z0-9]+$/;
  const oneOffButtonId = valid(
    'STRIPE_DONATE_ONE_OFF_BUTTON_ID',
    button,
    'a Buy Button ID (buy_btn_…)',
  );
  const monthlyButtonId = valid(
    'STRIPE_DONATE_MONTHLY_BUTTON_ID',
    button,
    'a Buy Button ID (buy_btn_…)',
  );
  if (!publishableKey || (!oneOffButtonId && !monthlyButtonId))
    return undefined;
  return {
    publishableKey,
    oneOffButtonId,
    monthlyButtonId,
    donorPortalUrl: valid(
      'STRIPE_DONOR_PORTAL_URL',
      /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/,
      'a Stripe portal login page',
    ),
  };
}
