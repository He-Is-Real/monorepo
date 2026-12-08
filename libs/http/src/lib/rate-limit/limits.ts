/**
 * Every rate limit, in one table (Joel 2026-11-21: "one limits file in the shared
 * library"). A group is a set of routes that share one count per caller; the services attach
 * groups to their controllers (each API's `app.module.ts`), and web's `proxy.ts` uses the
 * `web*` groups. Changing a number is a reviewed change and a deploy.
 *
 * Each running copy counts in its own memory: with two copies a caller can get up to
 * twice a number, and a restart starts the counts again. Counts are a sliding window: a caller's
 * count covers the last `windowMs`, not a clock minute that resets (Joel, 2026-11-21).
 *
 * The numbers (Joel 2026-11-21: "dont rate limit moderators or admins themselves when
 * authed but do rate limit unauthenticated requests strictly. General user and public rate
 * limits are fine"): the decision document's "recommendation now" column
 * (`project/context/research/rate-limiting.html`): website pages 600 a minute, everything else
 * as first proposed. Its token bucket for public reading (30 at once, then 2 a second) is 120 a
 * minute here. Signed-in staff aren't limited at all; api-admin counts only the requests it
 * refuses for sign-in (`staffRefused`).
 *
 * No imports: web's proxy reads this file too (`@heisreal/http/rate-limits`).
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface RateLimit {
  /** Requests allowed per caller in any `windowMs`; the next one gets the generic error. */
  limit: number;
  windowMs: number;
  /**
   * `first`: of a caller's refused requests, only the first in each `windowMs` is logged, and
   * without the caller's address; the rest write nothing (REQ-LIM-021, WES-5). Every group the
   * APIs and worker-enrol use has it; otherwise every refused request's wide event is written.
   * Only the services read it: web's proxy.ts counts and logs its groups (and `health`) itself.
   */
  refusalLog?: 'first';
}

export const RATE_LIMITS = {
  // Every service's GET /health, per address.
  health: { limit: 60, windowMs: MINUTE, refusalLog: 'first' },

  // api-public-read. `publicReads`: per address (scripts calling it directly). `website`: web's
  // own server, which carries the website key, shares one large allowance: one visitor's
  // page makes a few reads, and web already counts each visitor (`webPages`).
  publicReads: { limit: 120, windowMs: MINUTE, refusalLog: 'first' },
  website: { limit: 3000, windowMs: MINUTE, refusalLog: 'first' },

  // web (proxy.ts), per visitor address: page loads and server actions; the sitemap separately.
  // Static files (/_next/static, images, the icon) aren't counted.
  webPages: { limit: 600, windowMs: MINUTE },
  webSitemap: { limit: 2, windowMs: MINUTE },

  // api-user, per address.
  /** The account, own stories and limits, themes, the favourites list. */
  accountReads: { limit: 120, windowMs: MINUTE, refusalLog: 'first' },
  /** Drafts (create, edit, submit, back to edit), agreeing, hearts. */
  accountWrites: { limit: 60, windowMs: MINUTE, refusalLog: 'first' },
  /** Upload grants (`POST /v1/stories/{id}/upload-url`), on top of `accountWrites`. */
  uploadGrants: { limit: 20, windowMs: HOUR, refusalLog: 'first' },
  /** "Download my data". */
  dataExport: { limit: 2, windowMs: HOUR, refusalLog: 'first' },
  /** Deleting the account or a story: its own count, so a busy account can still delete. */
  deletion: { limit: 10, windowMs: MINUTE, refusalLog: 'first' },
  /**
   * The browser's error reports (`POST /v1/error-reports`), anyone, signed in or
   * not: their own count, so reports after a bad spell never use up a person's saves. The same
   * number as `accountWrites`.
   */
  errorReports: { limit: 60, windowMs: MINUTE, refusalLog: 'first' },
  /**
   * The notices Clerk (through Svix) and Bunny Stream send (`POST /v1/webhooks/clerk` and
   * `/v1/webhooks/bunny`), one count for both (Joel 2026-12-08, WES-6: "600 notices a minute per
   * address, far above any real burst"). They come one per sign-up, deletion or finished video;
   * one past the limit gets the generic error, and the sender sends it again later.
   */
  webhooks: { limit: 600, windowMs: MINUTE, refusalLog: 'first' },

  // api-admin, per address: only requests it refuses for sign-in (not signed in, a refused
  // sign-in, or not staff) count, and an address over the limit gets the generic error before
  // sign-in is checked. A signed-in moderator or admin is never counted.
  staffRefused: { limit: 10, windowMs: MINUTE, refusalLog: 'first' },

  // worker-enrol's one route, `POST /v1/enrolments`, per address (Joel 2026-12-07, WES-5: "all
  // public endpoints must be limited"). A real machine tries every 5 minutes; a flood logs one
  // line per address a minute, not one per request.
  enrolments: { limit: 10, windowMs: MINUTE, refusalLog: 'first' },
} as const satisfies Record<string, RateLimit>;

export type RateLimitGroup = keyof typeof RATE_LIMITS;
