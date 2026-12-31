import { buttonVariants, Quiet, Text } from '@heisreal/web-ui';
import type { AgreementName } from '@/lib/legal-text';
import type { SharingConsent as SharingText } from '@/lib/share-legal';
import { SubmissionsLeft, submissionsState } from './allowance';
import { DraftConflict } from './draft-conflict';
import { previewHref } from './own-media';
import { ReviewSummary } from './review-summary';
import { SaveAndExitButton } from './save-and-exit';
import type { ShareApi, ThemeCategory } from './share-api';
import { type HeadingRef, type Step, useLimits } from './share-steps';
import { SharingConsent, useSharingConsent } from './sharing-consent';
import { Actions, primary, secondary, StepHeading } from './step-layout';
import { useEarlierPicture } from './story-picture';
import type { Draft } from './use-draft';
import { useSubmit } from './use-submit';

/**
 * Review and submit. Plan 4e: the testimony consent (agreed before the story started) covers
 * publishing it; the one box here is the optional social media sharing consent for this story,
 * unticked, with its words (they name every platform). Submitting is use-submit.ts.
 */
export function ReviewStep({
  heading,
  draft,
  owner,
  themes,
  sharing,
  calls,
  refreshLimits,
  refreshThemes,
  onAgreementNeeded,
  onEdit,
  onDone,
}: {
  heading: HeadingRef;
  draft: Draft;
  /** The signed-in person's Clerk user id: whose kept file names this tab shows. */
  owner: string;
  themes: ThemeCategory[];
  /** The latest social media sharing consent, read by the page's server; null if unreadable. */
  sharing: SharingText | null;
  calls: ShareApi;
  /** The page's limits and drafts read again (when the server's answer shows them stale). */
  refreshLimits: () => void;
  /** The themes read again (a chosen one was deleted meanwhile); null if unreadable. */
  refreshThemes: () => Promise<ThemeCategory[] | null>;
  /** A newer terms of use, testimony consent or sharing principles must be agreed first (the draft is kept). */
  onAgreementNeeded: (which: AgreementName) => void;
  onEdit: (step: Step) => void;
  onDone: () => void;
}) {
  const limits = useLimits();
  const storyId = draft.current().draftId;
  const consent = useSharingConsent(sharing, calls, storyId);
  // The weekly submissions are used up: submitting waits, said before they try.
  const waiting = !draft.submittedBefore && !!submissionsState(limits).until;
  const submission = useSubmit({
    draft,
    calls,
    limits,
    consent,
    waiting,
    refreshLimits,
    refreshThemes,
    onAgreementNeeded,
    onEdit,
    onDone,
  });
  const own = useEarlierPicture(
    calls,
    draft.draftId,
    draft.current,
    false,
    draft.reloads,
  );
  const { busy, problem, savingDraft } = submission;

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submission.submit();
      }}
    >
      <StepHeading heading={heading}>Review and submit</StepHeading>
      <ReviewSummary
        draft={draft}
        owner={owner}
        themes={themes}
        own={own}
        onEdit={onEdit}
      />
      {storyId && <PreviewLink storyId={storyId} />}
      <SharingConsent
        consent={consent}
        social={submission.social}
        setSocial={submission.setSocial}
        kept={!!submission.kept}
      />
      {waiting && (
        <Quiet className="mt-4">
          <SubmissionsLeft limits={limits} id="submit-waiting" />
        </Quiet>
      )}
      {problem && (
        <Text role="alert" tone="danger" className="mt-4">
          {problem}
        </Text>
      )}
      {draft.status === 'conflict' && (
        <div className="mt-4">
          <DraftConflict draft={draft} />
        </div>
      )}
      <Actions>
        <div className="flex flex-col-reverse gap-3 sm:flex-row">
          <button
            type="button"
            className={secondary}
            onClick={() => onEdit('details')}
          >
            Back
          </button>
          <SaveAndExitButton
            exit={{
              exiting: savingDraft,
              saveAndExit: submission.saveAsDraft,
            }}
            saving={draft.status === 'saving'}
            disabled={busy}
          />
        </div>
        <button
          type="submit"
          className={primary}
          disabled={busy || waiting || savingDraft}
          aria-describedby={waiting ? 'submit-waiting' : undefined}
        >
          {busy ? 'Submitting…' : 'Submit for review'}
        </button>
      </Actions>
      <Text size="small" tone="quiet" className="mt-4">
        Our team reads every story before it’s published.
      </Text>
    </form>
  );
}

/** A link (it navigates), shown as a button so it's plainly clickable (Joel, 2026-11-14). */
function PreviewLink({ storyId }: { storyId: string }) {
  return (
    <a
      href={previewHref(storyId)}
      target="_blank"
      rel="noopener"
      data-preview-button=""
      className={`${buttonVariants({ variant: 'outline', wrap: true })} mt-4 gap-3`}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-5 shrink-0 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]"
      >
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <span className="flex flex-col text-left">
        <span>See your story preview</span>
        <Text as="span" size="small" tone="quiet" weight="regular">
          Opens in a new tab
        </Text>
      </span>
    </a>
  );
}
