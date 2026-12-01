import { useEffect, useState } from 'react';
import { Checkbox, Heading, Text } from '@heisreal/web-ui';
import { agreementTexts } from '@/app/consent/actions';
import { LegalHtml } from '@/components/legal/legal-html';
import { PrivacyNoticeLink } from '@/components/legal/privacy-notice-link';
import { Redline } from '@/components/legal/redline';
import type { RedlineItem } from '@/lib/redline';
import type { SharingConsent as SharingText } from '@/lib/share-legal';
import type { ShareApi } from './share-api';

/**
 * The optional social media sharing consent on "Review and submit" (plan 4e): the words shown,
 * what changed when a newer version was saved meanwhile, and whether this story already allows
 * sharing. A story sent back for changes may already allow it: said, not asked again (it can't be
 * taken back). Read once; if that fails the box is offered (ticking it again changes nothing).
 */
export function useSharingConsent(
  /** The latest sharing consent, read by the page's server; null if unreadable. */
  initial: SharingText | null,
  calls: ShareApi,
  storyId: string | null,
) {
  // The page's, or the latest after a newer one was saved meanwhile.
  const [sharing, setSharing] = useState(initial);
  const [changes, setChanges] = useState<RedlineItem[] | null>(null);
  const [alreadyShared, setAlreadyShared] = useState(false);
  useEffect(() => {
    if (!storyId) return;
    let live = true;
    calls
      .story(storyId)
      .then((story) => {
        if (live && story?.socialMediaSharingConsent) setAlreadyShared(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [calls, storyId]);
  /** A newer sharing consent was saved meanwhile: its words and what changed, read again. */
  async function renew() {
    const shown = sharing?.version ?? null;
    const latest = await agreementTexts(
      'social-media-sharing-consent',
      shown,
    ).catch(() => ({ ok: false }) as const);
    if (latest.ok) {
      setSharing({
        version: latest.latest.version,
        html: latest.latest.html,
      });
      setChanges(latest.redline);
    }
  }
  return {
    sharing,
    changes,
    alreadyShared,
    /** Whether the box is offered. */
    offered: !!sharing && !alreadyShared,
    renew,
  };
}

export type SharingChoice = ReturnType<typeof useSharingConsent>;

/**
 * What the person agreed to (the testimony consent covers publishing), and the sharing box,
 * unticked, with its words (they name every platform). A submission whose outcome is unknown is
 * sent again exactly as it was, so its choice is shown as sent and can't change until resolved.
 */
export function SharingConsent({
  consent,
  social,
  setSocial,
  kept,
}: {
  consent: SharingChoice;
  social: boolean;
  setSocial: (social: boolean) => void;
  /** A submission whose outcome is unknown is kept. */
  kept: boolean;
}) {
  const { sharing, changes } = consent;
  return (
    <div className="mt-6 flex flex-col gap-3">
      <Text size="small" tone="quiet">
        You’ve agreed to your stories being published on heisreal.today once a
        moderator approves them (our testimony consent).
      </Text>
      {consent.alreadyShared && (
        <Text data-shared="" size="small" tone="quiet">
          You’ve already allowed us to share this story on social media.
        </Text>
      )}
      {consent.offered && sharing && (
        <div
          data-sharing-box={sharing.version}
          className="sm:rounded-xl sm:border sm:border-border sm:p-4"
        >
          <Heading level={3} size="sub" className="mb-2">
            Sharing on social media{' '}
            <Text as="span" size="inherit" tone="quiet" weight="regular">
              (optional)
            </Text>
          </Heading>
          {changes && changes.length > 0 && (
            <Redline
              items={changes}
              label="What changed in the social media sharing consent"
              className="mb-3"
            />
          )}
          <section
            aria-label={`Social media sharing consent, version ${sharing.version}`}
            tabIndex={0}
            className="mb-3 max-h-[40svh] overflow-y-auto rounded-lg bg-raised px-3 py-3 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:px-4"
          >
            <LegalHtml html={sharing.html} />
          </section>
          <Checkbox
            card
            checked={social}
            onChange={(e) => setSocial(e.target.checked)}
            disabled={kept}
            aria-describedby={kept ? 'social-kept' : undefined}
          >
            I agree to He Is Real Today sharing this story on social media, as
            set out above.{' '}
            <Text as="span" size="inherit" tone="quiet">
              (Optional, for this story only.)
            </Text>
          </Checkbox>
          {kept && (
            <Text id="social-kept" size="small" tone="quiet" className="mt-2">
              Kept as you sent it, until we know whether your story was
              submitted.
            </Text>
          )}
          <PrivacyNoticeLink className="mt-2" />
        </div>
      )}
    </div>
  );
}
