'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';
import { Button, Notice, Text } from '@heisreal/web-ui';
import {
  PRIVACY_NOTICE_PATH,
  PRIVACY_NOTICE_SEEN_KEY,
  privacyNoticeStep,
  readPrivacyNoticeSeen,
  writePrivacyNoticeSeen,
} from '@/lib/privacy-notice-seen';

// The number this browser keeps (privacy-notice-seen.ts), read once per page load and shared by
// every render; another tab changing it (the `storage` event) is read again.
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
const getSnapshot = (): number | null => {
  if (cached === undefined)
    cached = readPrivacyNoticeSeen(() => window.localStorage);
  return cached;
};
/** On the server and while hydrating: not read yet, so no banner. */
const getServerSnapshot = (): undefined => undefined;

function remember(version: number): void {
  writePrivacyNoticeSeen(() => window.localStorage, version);
  // Kept for this page load even when the storage refuses it, so the banner stops either way.
  cached = version;
  notify();
}

/**
 * "Our privacy notice has changed" (RQ-60, decided as PB-1 and PB-2), for every visitor, signed in
 * or not: shown when this browser last showed an older privacy-notice version than `latest`.
 * "Read what's changed", "OK" or opening the privacy notice keeps `latest`, and it stops. A first
 * visit keeps `latest` without a banner. Nothing is sent to our servers. Looks and sits like the
 * testimony consent's banner (consent-prompts.tsx).
 */
export function PrivacyNoticeBannerView({ latest }: { latest: number | null }) {
  const pathname = usePathname();
  const seen = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const step =
    seen === undefined
      ? { show: false, remember: null }
      : privacyNoticeStep(seen, latest, pathname === PRIVACY_NOTICE_PATH);

  useEffect(() => {
    if (step.remember !== null) remember(step.remember);
  }, [step.remember]);

  if (!step.show || latest === null) return null;
  const dismiss = () => remember(latest);

  return (
    <div className="mx-auto max-w-[90rem] px-4 pt-4 sm:px-10">
      <Notice
        kind="info"
        as="section"
        aria-labelledby="privacy-banner-title"
        data-privacy-banner=""
      >
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-0 flex-[1_1_20rem]">
            <Text as="h2" weight="bold" tone="normal" id="privacy-banner-title">
              Our privacy notice has changed
            </Text>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap gap-2">
            <Button asChild wrap>
              <Link href={PRIVACY_NOTICE_PATH} onClick={dismiss}>
                Read what’s changed
              </Link>
            </Button>
            <Button variant="outline" wrap onClick={dismiss}>
              OK
            </Button>
          </div>
        </div>
      </Notice>
    </div>
  );
}
