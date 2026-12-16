import { randomInt } from 'node:crypto';
import { WEB_URL } from './playwright.config';

// A video's caption file at Bunny, as anyone can fetch it: no token. Captions are there only
// while the story is published (REQ-TRN-022), and the owner wants to know how quickly they come and
// go (TC13, TC14). Two ways to ask:
// - `stored`: Bunny's storage answers, whatever the CDN holds. The CDN leaves the query out of its
//   cache key, so a `?nocache=…` could still get a cached copy; extra slashes in the path make a key
//   of their own, and storage reads the same file;
// - `viewer`: as a viewer fetches it. The CDN never caches a caption file (TC17, the edge rule in
//   infra/terraform/modules/bunny), so it comes and goes with the stored one. Without that rule a
//   file fetched once stays readable here for up to 30 days after it is deleted.

export interface CaptionFile {
  /** The file's address; `host` is the Stream library's CDN host. */
  url: string;
  stored(): Promise<number>;
  viewer(): Promise<number>;
}

export function captionFile(
  host: string,
  videoId: string,
  language = 'en',
): CaptionFile {
  const url = `https://${host}/${videoId}/captions/${language}.vtt`;
  const status = async (address: string) => {
    const res = await fetch(address, {
      redirect: 'error',
      cache: 'no-store',
      headers: { referer: `${WEB_URL}/` },
      signal: AbortSignal.timeout(10_000),
    });
    await res.arrayBuffer();
    return res.status;
  };
  return {
    url,
    stored: () =>
      status(
        `https://${host}/${slashes()}${videoId}/${slashes()}captions/${slashes()}${language}.vtt`,
      ),
    viewer: () => status(url),
  };
}

/** Up to 99 slashes: three of these make a path no one has asked for before. */
const slashes = () => '/'.repeat(randomInt(100));

/**
 * Watches `checks` until each has said yes or `limitMs` runs out: the seconds from `since` to
 * each one's first yes, or null. A check that throws has not said yes.
 */
export async function secondsUntil<K extends string>(
  since: Date,
  limitMs: number,
  checks: Record<K, () => Promise<boolean>>,
): Promise<Record<K, number | null>> {
  const names = Object.keys(checks) as K[];
  const found = {} as Record<K, number | null>;
  const deadline = Date.now() + limitMs;
  for (;;) {
    for (const name of names) {
      if (
        found[name] === undefined &&
        (await checks[name]().catch(() => false))
      ) {
        found[name] = (Date.now() - since.getTime()) / 1000;
      }
    }
    if (names.every((n) => found[n] !== undefined) || Date.now() >= deadline) {
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  for (const name of names) found[name] ??= null;
  return found;
}

/** Prints each time, one line each: `after approval, captions stored: 1.2 s`. */
export function printTimes(
  after: string,
  times: Record<string, number | null>,
  limitMs: number,
) {
  for (const [what, s] of Object.entries(times)) {
    const took =
      s === null ? `not within ${limitMs / 1000} s` : `${s.toFixed(1)} s`;
    console.log(`after ${after}, captions ${what}: ${took}`);
  }
}
