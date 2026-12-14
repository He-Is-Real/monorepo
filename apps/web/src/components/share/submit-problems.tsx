import { textLinkVariants } from '@heisreal/web-ui';
import { ourSideProblem, restartingProblem } from '@/components/errors/problem';
import {
  ApiUserProblem,
  ApiUserUnavailable,
  plainMessage,
  restartWait,
} from '@/lib/api-user';
import type { StoryFormat, SubmissionLimits, ThemeCategory } from './share-api';
import { formatWhen } from './allowance';
import { NOUN, type Step, themeRule } from './share-steps';

/**
 * What a refused or failed submission means, and the words "Review and submit" shows for it
 * (use-submit.ts sends the submission; this says what its answer means).
 */

/** No answer, or a server error: the submission may or may not have gone through. */
export const outcomeUnknown = (err: unknown) =>
  err instanceof ApiUserUnavailable ||
  (err instanceof ApiUserProblem && err.status >= 500);

/** Refused because the story is no longer a draft that can be sent as it was. */
export const storyMoved = (err: unknown) =>
  err instanceof ApiUserProblem &&
  (err.code === 'story_not_submittable' || err.code === 'story_locked');

/** A newer testimony consent or terms of use to agree to first, if that's why it was refused. */
export function agreementNeeded(
  err: unknown,
): 'testimony-consent' | 'terms-of-use' | null {
  if (!(err instanceof ApiUserProblem)) return null;
  if (err.code === 'testimony_consent_required') return 'testimony-consent';
  if (err.code === 'terms_agreement_required') return 'terms-of-use';
  return null;
}

/** Whether a chosen theme has left the list (deleting a theme moves the story's version on). */
export const themeGone = (chosen: string[], fresh: ThemeCategory[]) =>
  chosen.some((id) => !fresh.some((c) => c.themes.some((t) => t.id === id)));

/**
 * A failure on our side (#206): the database restarting, named, else only the plain message
 * ("We couldn't reach He Is Real…" when the call got no answer), then `kept` if given.
 */
export function failure(err: unknown, kept?: string): React.ReactNode {
  const restarting = restartWait(err);
  return restarting !== undefined
    ? restartingProblem(err, restarting, kept)
    : ourSideProblem(err, kept);
}

/** A problem's words, then the link that goes where it can be put right. */
export function withLink(
  message: React.ReactNode,
  label: string,
  onClick: () => void,
): React.ReactNode {
  return (
    <>
      {message}{' '}
      <button
        type="button"
        className={textLinkVariants({ kind: 'standalone' })}
        onClick={onClick}
      >
        {label}
      </button>
    </>
  );
}

/** A chosen theme was deleted meanwhile; the person chooses again from the new list. */
export const chooseThemesAgain = (
  message: string,
  onEdit: (step: Step) => void,
) => withLink(`${message}.`, 'Choose themes', () => onEdit('details'));

export interface RefusalContext {
  limits: SubmissionLimits;
  format: StoryFormat;
  onEdit: (step: Step) => void;
  /** The page's limits and drafts read again (the server's answer shows them stale). */
  refreshLimits: () => void;
  refreshThemes: () => Promise<ThemeCategory[] | null>;
  /** Takes the chosen themes off the draft. */
  clearThemes: () => void;
}

/** The words for a submission api-user refused (nothing was submitted), doing what it asks. */
export function refusalProblem(
  err: ApiUserProblem,
  c: RefusalContext,
): React.ReactNode {
  const p = err.problem as ApiUserProblem['problem'] & {
    availableAt?: string;
  };
  const toUpload = () => c.onEdit('write');
  switch (p.code) {
    case 'weekly_submission_limit_reached':
      if (!p.availableAt) break;
      // The numbers on the page were stale: the server's answer says it, and they follow.
      c.refreshLimits();
      return `You’ve sent as many stories for review as you can this week. Your story is saved as a draft: you can submit it from ${formatWhen(new Date(p.availableAt))}.`;
    case 'story_text_too_short':
      return withLink(
        <>
          Your story needs at least{' '}
          {c.limits.storyText.min.toLocaleString('en-GB')} characters to be
          submitted.
        </>,
        'Keep writing',
        toUpload,
      );
    case 'story_text_too_long':
    case 'theme_count':
      return overLimit(err, c, p.code === 'story_text_too_long');
    case 'media_not_uploaded':
    case 'media_failed':
    case 'media_over_limit':
      return withLink(
        plainMessage(err, `Your ${NOUN[c.format]} isn’t ready to submit yet.`),
        'Go to your upload',
        toUpload,
      );
    case 'image_not_uploaded':
      return withLink(
        plainMessage(err, 'Your picture hasn’t finished uploading.'),
        'Go to your picture',
        toUpload,
      );
    case 'themes_changed':
      // A chosen theme was deleted meanwhile. The list is read again and the person
      // chooses again (useDraft clears the choice when a save says so; here, submit did).
      void c.refreshThemes();
      c.clearThemes();
      return chooseThemesAgain(
        plainMessage(err, 'Themes have changed, please choose again'),
        c.onEdit,
      );
  }
  return plainMessage(
    err,
    'Your story couldn’t be submitted. Please try again.',
  );
}

/**
 * The limits in force apply to every submission (Joel, 2026-10-30): the server's message says
 * which limit and its value; the person edits the draft, then submits.
 */
function overLimit(
  err: ApiUserProblem,
  c: RefusalContext,
  tooLong: boolean,
): React.ReactNode {
  return withLink(
    plainMessage(
      err,
      tooLong
        ? 'Your story is longer than the current limit. Shorten it, then submit.'
        : `${themeRule(c.limits.themes.min, c.limits.themes.max)}, then submit.`,
    ),
    tooLong ? 'Shorten it' : 'Change themes',
    () => c.onEdit(tooLong ? 'write' : 'details'),
  );
}
