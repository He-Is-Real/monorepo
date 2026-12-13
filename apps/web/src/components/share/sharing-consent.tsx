import { useEffect, useState } from 'react';
import { Checkbox, Heading, Text } from '@heisreal/web-ui';
import { FoldedText } from '@/components/legal/folded-text';
import { PrivacyNoticeLink } from '@/components/legal/privacy-notice-link';
import type { Unanswered } from '@/lib/load-answered';
import { loadAgreementTexts } from '@/lib/load-agreement-texts';
import type { RedlineItem } from '@/lib/redline';
import type { SharingConsent as SharingText } from '@/lib/share-legal';
import type { ShareApi } from './share-api';

/**
 * The optional social media sharing consent on "Review and submit" (plan 4e): the words shown,
 * folded away (CL2), what changed when a newer version was saved meanwhile, and whether this story already allows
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
  /** The version the page showed before a newer one was saved meanwhile. */
  const [since, setSince] = useState<number | null>(null);
  /** Counts those saves: each one folds the text again with its switch off (CL1). */
  const [round, setRound] = useState(0);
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
  /**
   * A newer sharing consent was saved meanwhile: its words and what changed, read again
   * (`GET /agreement-texts`). Gives the version now shown, or why it couldn't be read (no answer,
   * the database restarting, or a failure on our side), with that call's reference.
   */
  async function renew(): Promise<number | Unanswered> {
    const shown = sharing?.version ?? null;
    const latest = await loadAgreementTexts(
      'social-media-sharing-consent',
      shown,
    );
    if (latest.ok) {
      setSharing({
        version: latest.latest.version,
        html: latest.latest.html,
      });
      setChanges(latest.redline);
      setSince(latest.from?.version ?? null);
    }
    setRound((n) => n + 1);
    return latest.ok ? latest.latest.version : latest;
  }
  return {
    sharing,
    changes,
    since,
    round,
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
  const { sharing, changes, since, round } = consent;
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
          <FoldedText
            key={round}
            document="social-media-sharing-consent"
            name="sharing consent"
            version={sharing.version}
            html={sharing.html}
            since={changes && changes.length > 0 ? since : null}
            changes={changes}
            className="mb-3"
          />
          <Checkbox
            card
            checked={social}
            onChange={(e) => setSocial(e.target.checked)}
            disabled={kept}
            aria-describedby={kept ? 'social-kept' : undefined}
          >
            I agree to He Is Real Today sharing this story on social media, as
            set out in the sharing consent.{' '}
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
