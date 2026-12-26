import {
  apiAdminUrl,
  apiUserUrl,
  bunnyOrigins,
  type BunnyOrigins,
  clerkFrontendHost,
} from './config';

/** What the page policy is built from: this environment's addresses (config.ts). */
export interface PolicySources {
  /** The Clerk instance's own host, when Clerk is set up. */
  clerkHost: string | undefined;
  /** api-user's and api-admin's origins, where set. */
  apis: (string | undefined)[];
  bunny: BunnyOrigins;
  /** Next's development server only: React's dev build needs `eval`. */
  development: boolean;
}

/**
 * The website's page policy (Joel, HDR-3 C, 1 Dec 2026): a fixed allow-list naming only the
 * sites the pages use. Sent as `Content-Security-Policy-Report-Only` for now (proxy.ts), so a
 * load it would refuse only shows in the browser. No report address (Joel, HDR-4 A, 2 Dec 2026,
 * REQ-DIR-034): the tests catch refusals instead. The website's Playwright tests and the dev
 * behaviour suite fail on any refusal a page, frame or worker reports (libs/policy-watch), and
 * the policy tests fail if a `report-uri` or `report-to` appears.
 *
 * - Clerk: its instance address and `*.protect.clerk.com` (its abuse-protection script, and its
 *   calls on any port) for its scripts and calls,
 *   Cloudflare's bot check (script and frame), its pictures, workers from `'self' blob:`, and
 *   `'unsafe-inline'` styles, which it writes at run time.
 * - Stripe's Buy Button on /donate: its script and frames, `hooks.stripe.com` frames and
 *   `api.stripe.com` calls (Stripe's list for Stripe.js). Its payment page opens on its own.
 * - Bunny: the player's frames, our two picture hosts and, on the review page, our storage host's
 *   pictures; uploads to Stream (`video.bunnycdn.com`) and to our storage host. `blob:` pictures and video are the share
 *   page's previews of a person's own files.
 * - Fonts are our own build files. The browser calls api-user and api-admin, never
 *   api-public-read (web's server does).
 * - Scripts keep `'unsafe-inline'`: Next writes its page data as inline scripts that change per
 *   page (the strict nonce policy is a later trial).
 *
 * `frame-ancestors` is not here: a report-only policy can't carry it, and HDR-1's enforced
 * `frame-ancestors 'none'` is its own header (proxy.ts).
 */
export function buildPolicy(s: PolicySources): string {
  const clerk = s.clerkHost ? [`https://${s.clerkHost}`] : [];
  const cloudflare = 'https://challenges.cloudflare.com';
  const stripeScripts = ['https://js.stripe.com', 'https://*.js.stripe.com'];
  const directives: Record<string, (string | undefined)[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      "'unsafe-inline'",
      ...(s.development ? ["'unsafe-eval'"] : []),
      ...clerk,
      'https://*.protect.clerk.com',
      cloudflare,
      ...stripeScripts,
    ],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': [
      "'self'",
      'blob:',
      // Clerk's sign-in draws small data: images (found by the dev behaviour suite's policy watch, HDR-4).
      'data:',
      'https://img.clerk.com',
      ...s.bunny.pictures,
      // The review page shows a story's picture as it is stored.
      s.bunny.storage,
    ],
    'media-src': ["'self'", 'blob:'],
    'font-src': ["'self'"],
    'connect-src': [
      "'self'",
      ...s.apis,
      ...clerk,
      'https://*.protect.clerk.com:*',
      'https://api.stripe.com',
      'https://video.bunnycdn.com',
      s.bunny.storage,
    ],
    'frame-src': [
      s.bunny.player,
      cloudflare,
      ...stripeScripts,
      'https://hooks.stripe.com',
    ],
    'worker-src': ["'self'", 'blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) =>
      [name, ...new Set(sources.filter((x): x is string => !!x))].join(' '),
    )
    .join('; ');
}

let built: string | undefined;

/**
 * The page policy for this copy of the server, built from its environment the first time a
 * request asks for it and kept until the copy stops (the addresses never change while it runs).
 * Never at build time: the same image serves every environment.
 */
export function pagePolicy(): string {
  built ??= buildPolicy({
    clerkHost: clerkFrontendHost(),
    apis: [apiUserUrl(), apiAdminUrl()],
    bunny: bunnyOrigins(),
    development: process.env['NODE_ENV'] === 'development',
  });
  return built;
}
