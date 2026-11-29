'use client';

import { useSyncExternalStore } from 'react';
import {
  PRIVACY_NOTICE_SEEN_KEY,
  readPrivacyNoticeSeen,
  writePrivacyNoticeSeen,
} from '@/lib/privacy-notice-seen';

// The number this browser keeps (privacy-notice-seen.ts), shared by the header's banner and the
// privacy notice page, so keeping a number on one hides the banner at once on the other. Read
// once per page load; another tab changing it (the `storage` event) is read again.

let cached: number | null | undefined;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
const onStorage = (event: StorageEvent) => {
  if (event.key !== null && event.key !== PRIVACY_NOTICE_SEEN_KEY) return;
  cached = undefined;
  notify();
};
const subscribe = (listener: () => void) => {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
};

/** The kept number now (null: none). */
export function privacyNoticeSeen(): number | null {
  if (cached === undefined)
    cached = readPrivacyNoticeSeen(() => window.localStorage);
  return cached;
}

/** On the server and while hydrating: not read yet. */
const notRead = (): undefined => undefined;

/** The kept number, or undefined until the browser has read it. */
export function usePrivacyNoticeSeen(): number | null | undefined {
  return useSyncExternalStore(subscribe, privacyNoticeSeen, notRead);
}

/** Keeps `version`, unless a newer number is kept already. */
export function keepPrivacyNoticeSeen(version: number): void {
  const seen = privacyNoticeSeen();
  if (seen !== null && seen >= version) return;
  writePrivacyNoticeSeen(() => window.localStorage, version);
  // Kept for this page load even when the storage refuses it, so the banner stops either way.
  cached = version;
  notify();
}

/** Tests only: forget the number read, as a new page load would. */
export function resetPrivacyNoticeStoreForTests(): void {
  cached = undefined;
}
