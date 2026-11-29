'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { Button, Notice, Text } from '@heisreal/web-ui';
import {
  PRIVACY_NOTICE_PATH,
  privacyNoticeStep,
  seenAfterShowing,
} from '@/lib/privacy-notice-seen';
import {
  keepPrivacyNoticeSeen,
  usePrivacyNoticeSeen,
} from '@/lib/privacy-notice-store';

/**
 * "Our privacy notice has changed" (PB-1 and PB-2), for every visitor, signed in or not: shown
 * when this browser last showed an older privacy-notice version than `latest`. "Read what's
 * changed" or "OK" keeps `latest`, and it stops; so does the privacy notice page, which keeps the
 * version it showed (PrivacyNoticeShown). A first visit keeps `latest` without a banner. Nothing is
 * sent to our servers. Looks and sits like the testimony consent's banner (consent-prompts.tsx).
 *
 * `latest` is read when the page loads and stays as it was while the person moves around the
 * site without a full load; the privacy notice page keeps the number it showed itself.
 */
export function PrivacyNoticeBannerView({ latest }: { latest: number | null }) {
  const seen = usePrivacyNoticeSeen();
  const step =
    seen === undefined
      ? { show: false, remember: null }
      : privacyNoticeStep(seen, latest);

  useEffect(() => {
    if (step.remember !== null) keepPrivacyNoticeSeen(step.remember);
  }, [step.remember]);

  if (!step.show || latest === null) return null;
  const dismiss = () => keepPrivacyNoticeSeen(latest);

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

/**
 * On the privacy notice page, once its text has rendered: keeps the version it showed, never a
 * larger number, and never lower than the one kept (seenAfterShowing). Renders nothing.
 */
export function PrivacyNoticeShown({ version }: { version: number }) {
  const seen = usePrivacyNoticeSeen();
  const keep = seen === undefined ? null : seenAfterShowing(seen, version);
  useEffect(() => {
    if (keep !== null) keepPrivacyNoticeSeen(keep);
  }, [keep]);
  return null;
}
