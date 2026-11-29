// The privacy-notice banner's memory (RQ-60, decided as PB-1 and PB-2): one number in this
// browser's local storage, the newest privacy-notice version the site has shown here. It is never
// sent to our servers, and nobody is recorded as having read the notice. Essential storage, like
// the light or dark choice, so it needs no consent.

export const PRIVACY_NOTICE_SEEN_KEY = 'heisreal:privacy-notice-seen';

/** Where the privacy notice's latest version is shown: opening it counts as seeing it. */
export const PRIVACY_NOTICE_PATH = '/privacy';

const VERSION = /^(0|[1-9][0-9]{0,8})$/;

/**
 * The number this browser keeps, or null when there is none, it isn't a version number, or the
 * storage can't be read. Takes the storage as a getter: under some storage policies merely
 * reading `window.localStorage` throws.
 */
export function readPrivacyNoticeSeen(
  getStorage: () => Pick<Storage, 'getItem'>,
): number | null {
  try {
    const raw = getStorage().getItem(PRIVACY_NOTICE_SEEN_KEY);
    return raw !== null && VERSION.test(raw) ? Number(raw) : null;
  } catch {
    return null;
  }
}

/** Keeps `version` as the newest shown; storage that refuses it changes nothing. */
export function writePrivacyNoticeSeen(
  getStorage: () => Pick<Storage, 'setItem'>,
  version: number,
): void {
  try {
    getStorage().setItem(PRIVACY_NOTICE_SEEN_KEY, String(version));
  } catch {
    // Storage off or full: the banner then behaves as for a first visit next time.
  }
}

export interface PrivacyNoticeStep {
  /** Show "Our privacy notice has changed". */
  show: boolean;
  /** The number to keep now, without showing anything; null to keep nothing. */
  remember: number | null;
}

/**
 * What the banner does on a page, from the number kept (`seen`), the latest version's number
 * (`latest`, null when it can't be read) and whether this page is the privacy notice itself.
 *
 * - The latest unknown: nothing (no banner, nothing kept).
 * - Nothing kept (a first visit, or cleared data): no banner; the latest is kept.
 * - An older number kept: the banner, unless this is the privacy notice, which keeps the latest.
 * - The latest or newer kept: nothing.
 */
export function privacyNoticeStep(
  seen: number | null,
  latest: number | null,
  onPrivacyNotice: boolean,
): PrivacyNoticeStep {
  if (latest === null) return { show: false, remember: null };
  if (seen === null) return { show: false, remember: latest };
  if (seen >= latest) return { show: false, remember: null };
  return onPrivacyNotice
    ? { show: false, remember: latest }
    : { show: true, remember: null };
}
