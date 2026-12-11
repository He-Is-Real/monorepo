import { type NextRequest, NextResponse } from 'next/server';
import {
  callerKey,
  RATE_LIMITS,
  type RateLimitGroup,
  rateLimitsActive,
  SlidingWindowCounter,
} from '@heisreal/http/rate-limits';
import {
  type SearchEventInput,
  type WideEvent,
  writeSearchEvent,
} from '@heisreal/logging/event';
import { parseBrowseSearch } from '@/lib/browse-query';
import { holdUntilResponse } from '@/lib/request-end';
import { robotsNoindex, serverNow } from '@/lib/config';
import { pagePolicy } from '@/lib/content-security-policy';
import {
  cacheFields,
  clientFields,
  startRequestEvent,
  WEB_SERVICE,
} from '@/lib/request-event';
import { signedIn } from '@/lib/signed-in';
import {
  isPrefetch,
  requestTraceparent,
  visitorAddress,
  visitorUserAgent,
} from '@/lib/visitor-address';

/**
 * Four jobs, on every page and asset, including /health:
 *
 * 1. Dev is public but not a real site yet: unless indexing is explicitly allowed (INDEXING=allow
 *    and a site URL; OpenTofu refuses it in dev), every response tells search engines not to
 *    index or follow it (Next's own trailing-slash redirects run before the proxy; they point at
 *    pages that carry it). The layout's robots meta tag says the same for pages.
 *
 * 2. The security headers (`SECURITY_HEADERS` below) and the page policy, on every answer the proxy sees, errors
 *    and not-found pages included.
 *
 * 3. Rate limits (Joel 2026-11-21): page loads and server actions (which arrive as POSTs
 *    to a page) are counted per visitor address, in this copy's memory, in a sliding window
 *    (groups and numbers: libs/http limits.ts). Static files aren't counted. A visitor over a
 *    limit gets exactly what a crash gives: the request is rewritten to a page that fails to
 *    render, so Next answers as for any crash (its status and the site's error page, app/error.tsx), nothing
 *    that says it was a limit. Only
 *    the log says so, naming the group, never the address.
 *
 * 4. The request's wide event (writing-logs skill, Joel 22–24 Nov 2026), started here: the
 *    path (never the query), the visitor's address and browser (plain), the page's cache policy,
 *    the rate-limit decision, the proxy's own time (`http.proxy_ms`) and whether the visitor looks
 *    signed in (`user.signed_in`, from Clerk's `__client_uat` cookie; see below). Next runs the proxy
 *    before the page and gives it no end-of-response hook (its `after` runs when the proxy's own
 *    answer is done), so the event is held until Next's span for the page ends and then written
 *    with the route pattern, the page's result and whole time (lib/request-end.ts); a server error is also
 *    the error line `onRequestError` writes with the same `ref` (instrumentation.ts). A search (`/stories` with
 *    words or themes) also has its own search event, made here, the one place that sees every
 *    search with the visitor's address: who searched only as search-key hashes, and no
 *    `ref`. It is written beside the request's event, with the number of stories the page
 *    showed. api-public-read writes none for web's own calls.
 *
 * The request headers read (`visitorAddress` and the rest, web's second header carve-out) are the
 * visitor's address, browser, trace and whether Next is prefetching. The one cookie looked at is
 * Clerk's `__client_uat` and its suffixed copy (`signedIn`, lib/signed-in.ts; LGG-1 A, Joel
 * 2 Dec 2026, the named exception to D32 "web's server never reads cookies"): only whether it
 * holds a sign-in time, never its value, and no other cookie, the session cookie included. It is a
 * hint and runs slightly high (a session that ended while the browser was closed still counts). In the self-hosted Node server
 * Cloud Run runs, this file is loaded once per copy, so its counters last between requests;
 * they start again when a copy starts. Limits are on only where Cloud Run runs the site
 * (`K_SERVICE`, which Cloud Run sets itself), so local runs and the e2e servers never trip them;
 * one e2e server sets it to turn them on (e2e/rate-limits.e2e.ts). Their clock is `serverNow()`, pinned in
 * e2e.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // Next's build output and our public files: no event (Cloud Run's request line has them).
  if (isStaticFile(pathname))
    return NextResponse.next({ headers: responseHeaders() });
  const traceparent = requestTraceparent(request);
  const event = startRequestEvent(traceparent);
  const ip = visitorAddress(request);
  const userAgent = visitorUserAgent(request);
  let search: SearchEventInput | undefined;
  try {
    event.set({
      http: { method: request.method, path: pathname },
      client: clientFields(ip, userAgent),
      cache: cacheFields(pathname),
      user: { signed_in: signedIn(request) },
    });
    const limited = rateLimited(request, ip, event);
    const headers = responseHeaders();
    if (limited) {
      // Rendered by Next as a real crash, at the same URL (something-went-wrong/). Server
      // actions (the only POSTs our pages take) go to a route handler, which never runs one.
      const crash = request.nextUrl.clone();
      crash.pathname =
        request.method === 'POST' ? `${CRASH_PATH}/action` : CRASH_PATH;
      crash.search = '';
      return NextResponse.rewrite(crash, { headers });
    }
    search = searchOf(request, ip, userAgent, event);
    return NextResponse.next({ headers });
  } finally {
    const ms = event.elapsedMs();
    event.set({ http: { proxy_ms: ms } });
    event.message(
      `${request.method} page ${event.outcome ?? 'ok'} in ${ms} ms (proxy)`,
    );
    // Its span sits under Next's own request span, which names the route.
    event.spanName(`proxy ${request.method}`);
    // Written once the page is sent, with its route, result and whole time, and the search's
    // own event with the number of stories found (request-end.ts); at once where nothing would
    // write them later.
    if (!holdUntilResponse(event, request.method, traceparent, search)) {
      event.write();
      if (search) writeSearchEvent(search);
    }
  }
}

export const config = {
  // Every page and asset, including /health.
  matcher: '/:path*',
};

const counters = new Map<RateLimitGroup, SlidingWindowCounter>();

function counter(group: RateLimitGroup): SlidingWindowCounter {
  let c = counters.get(group);
  if (!c) {
    c = new SlidingWindowCounter({
      windowMs: RATE_LIMITS[group].windowMs,
      now: serverNow,
    });
    counters.set(group, c);
  }
  return c;
}

/**
 * Files Next serves as they are, not counted: its build output and our own public files, named
 * exactly (a file-like ending on any other path is still counted, so `/stories/x.png` can't skip
 * the count).
 */
const STATIC_PREFIX = /^\/_next\/(?:static|image)\//;
const PUBLIC_FILES = new Set([
  '/favicon.ico',
  '/logo.png',
  '/og-default.png',
  '/hero-backdrop.webp',
  '/third-party-licences.txt',
]);

const isStaticFile = (pathname: string) =>
  STATIC_PREFIX.test(pathname) || PUBLIC_FILES.has(pathname);

/**
 * The website's security headers (Joel, HDR-1 and HDR-2, 1 Dec 2026). No site may show our pages
 * in a frame (REQ-LOOK-049): `frame-ancestors` for current browsers, X-Frame-Options for old
 * ones. The enforced policy carries that one directive only; the full page policy (HDR-3) is
 * report-only for now and added in `responseHeaders` (lib/content-security-policy.ts).
 * Links to other sites carry only our site name (Bunny's allowed-site lists need it, so not
 * `no-referrer`). A pop-up a page opens (a Stripe or Clerk window) keeps its link back to it.
 * The Permissions-Policy switches off device features no page uses. Full screen, picture in
 * picture, encrypted media and autoplay are left out on purpose: their default lets the Bunny
 * player frames have them through their `allow` attribute, and clipboard writes (Copy link) are
 * left at their default too. The camera and microphone are allowed to our own site only
 * (`(self)`), for the share page's recorder (BR1, BR16), never to other sites' embedded content (the
 * Bunny player's frames, Stripe's, Cloudflare's), even when a frame asks for them through `allow`;
 * a frame of our own pages would inherit them. Every page, not only /share:
 * the policy is the first page's, and the site moves to /share without loading a new one. No HSTS: Cloudflare's "Always Use HTTPS" forces HTTPS (HDR-5); X-Powered-By is off in next.config.js.
 */
const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Permissions-Policy': [
    ...[
      'accelerometer',
      'display-capture',
      'geolocation',
      'gyroscope',
      'hid',
      'magnetometer',
      'midi',
      'serial',
      'usb',
    ].map((feature) => `${feature}=()`),
    'camera=(self)',
    'microphone=(self)',
  ].join(', '),
};

/**
 * The security headers, the page policy (report-only, built from this copy's environment) and
 * the note telling search engines not to index dev (see above).
 */
const responseHeaders = (): Record<string, string> => ({
  ...SECURITY_HEADERS,
  'Content-Security-Policy-Report-Only': pagePolicy(),
  ...(robotsNoindex() ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
});

function groupOf(pathname: string): RateLimitGroup | undefined {
  if (isStaticFile(pathname)) return undefined;
  if (pathname === '/health') return 'health';
  if (pathname === '/sitemap.xml') return 'webSitemap';
  return 'webPages';
}

/**
 * Counts the request; whether its visitor is over the limit. The decision goes on the request's
 * event (`rate_limit.group`, `decision`), and a refusal sets `outcome: "rate_limited"`.
 */
function rateLimited(
  request: NextRequest,
  ip: string | undefined,
  event: WideEvent,
): boolean {
  if (!rateLimitsActive()) return false;
  const group = groupOf(request.nextUrl.pathname);
  if (!group || !ip) return false;
  const { limit } = RATE_LIMITS[group];
  const count = Math.ceil(counter(group).hit(callerKey(ip)));
  const refused = count > limit;
  event.set({
    rate_limit: { group, decision: refused ? 'refused' : 'allowed' },
  });
  if (refused) event.setOutcome('rate_limited', { force: true });
  return refused;
}

/**
 * The search event for a search a visitor made: a page load of `/stories` with words or
 * themes, not Next prefetching it. The terms and filters plain; who searched only as search-key
 * hashes; no `ref`. Written with the request's event once the page is sent, with the number of
 * stories found and the whole time (lib/request-end.ts); the times here are the proxy's, for when
 * it is written at once.
 */
function searchOf(
  request: NextRequest,
  ip: string | undefined,
  userAgent: string | undefined,
  event: WideEvent,
): SearchEventInput | undefined {
  if (request.method !== 'GET' || isPrefetch(request)) return undefined;
  const pathname = request.nextUrl.pathname.replace(/\/+$/, '');
  if (pathname !== '/stories') return undefined;
  const params: Record<string, string | string[]> = {};
  for (const key of new Set(request.nextUrl.searchParams.keys())) {
    const all = request.nextUrl.searchParams.getAll(key);
    params[key] = all.length === 1 ? all[0] : all;
  }
  const { filters } = parseBrowseSearch(params);
  if (!filters.q && !filters.themes.length) return undefined;
  return {
    service: WEB_SERVICE,
    route: '/stories',
    durationMs: event.elapsedMs(),
    outcome: event.outcome ?? 'ok',
    search: {
      q: filters.q || undefined,
      tags: filters.themes.length ? filters.themes : undefined,
      filters: { format: filters.format ?? undefined, sort: filters.sort },
    },
    who: { ip, userAgent },
  };
}

/** The page that fails like any crash. */
const CRASH_PATH = '/something-went-wrong';
