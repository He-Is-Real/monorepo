import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ourSideProblem, restartingProblem } from '@/components/errors/problem';
import {
  ApiUserProblem,
  isSystemError,
  restartWait,
  StaleVersion,
} from '@/lib/api-user';
import type { ShareApi, SubmissionLimits, ThemeCategory } from './share-api';
import type { Step } from './share-steps';
import { MY_SUBMISSIONS } from './save-and-exit';
import type { SharingChoice } from './sharing-consent';
import {
  agreementNeeded,
  chooseThemesAgain,
  failure,
  outcomeUnknown,
  refusalProblem,
  storyMoved,
  themeGone,
} from './submit-problems';
import type { Draft, SubmitAttempt } from './use-draft';

const NOT_SAVED = 'Your latest changes aren’t saved yet. Please try again.';
const THEMES_CHANGED = 'Themes have changed, please choose again';

export interface SubmitOptions {
  draft: Draft;
  calls: ShareApi;
  limits: SubmissionLimits;
  consent: SharingChoice;
  /** The weekly submissions are used up: submitting waits. */
  waiting: boolean;
  refreshLimits: () => void;
  refreshThemes: () => Promise<ThemeCategory[] | null>;
  onAgreementNeeded: (which: 'testimony-consent' | 'terms-of-use') => void;
  onEdit: (step: Step) => void;
  onDone: () => void;
}

/**
 * Submitting a draft for review, and "Save Draft and Exit" on "Review and submit". Ticked, the
 * sharing box's version goes with the submission and is recorded in the same write (both or
 * neither; a replay resolves both). If a newer version was saved meanwhile, the submission is
 * refused (409 `agreement_version_changed`), nothing is submitted, and the page shows the latest
 * words and what changed for the person to tick again; it never sends the old version again. The
 * story stays saved as a draft.
 */
export function useSubmit(o: SubmitOptions) {
  const { draft, calls, consent } = o;
  // A submission whose outcome is unknown (an answer lost) is sent again exactly as it was, so
  // its sharing choice is shown as sent, and can't change until it's resolved.
  const [kept, setKept] = useState(() => {
    const { draftId, version } = draft.current();
    return draftId && version ? draft.keptSubmit(draftId, version) : null;
  });
  const [social, setSocial] = useState(() => !!kept?.share);
  const [problem, setProblem] = useState<React.ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const [savingDraft, setSavingDraft] = useState(false);

  /** The kept submission is settled: the sharing box is the person's again. */
  const settle = (draftId: string) => {
    draft.settleSubmit(draftId);
    setKept(null);
  };

  /** Sent: the draft is done with. */
  const sent = (draftId: string, version: number) => {
    draft.settleSubmit(draftId);
    draft.setVersion(version);
    draft.forget();
  };

  /**
   * A submission whose outcome is unknown, sent again with its own Idempotency-Key: the person
   * already asked to send it, and api-user may still be working on it (Codex #212 round 2), so
   * reading the story's status can't tell. True once it's sent; false if it was refused (nothing
   * sent). Throws while the outcome is still unknown.
   */
  async function resolveKept(tried: SubmitAttempt): Promise<boolean> {
    try {
      const result = await calls.submit(
        tried.draftId,
        tried.version,
        tried.key,
        tried.share,
      );
      sent(tried.draftId, result.version);
      return true;
    } catch (err) {
      if (outcomeUnknown(err)) throw err;
      // Refused because the story moved on: the draft's one check (REQ-SAV-001, KC-24). Submitted
      // another way (a retry with another key) if it no longer reads as a draft; else, when
      // anything changed, the page asks to reload. Kept until the story is read (Codex #212
      // round 3): if that read fails, the outcome is still unknown, and the next try settles it.
      if (err instanceof StaleVersion) {
        const outcome = await draft.whenStale();
        if (outcome === 'unreadable') return false;
        settle(tried.draftId);
        return outcome === 'submitted';
      }
      const done =
        storyMoved(err) && (await draft.load(tried.draftId)) === false;
      settle(tried.draftId);
      return done;
    }
  }

  /**
   * "Save Draft and Exit" (Joel, 2026-11-14; nothing waits on Bunny, Joel 2026-11-10): the draft is kept
   * as it is, to come back to from My submissions (it's saved as the person goes; this makes sure
   * of it), and the page goes there. Not while a submission's outcome is unknown: that submission
   * is settled first, and if it went through, it's "Thank you", not a draft; if it can't be settled
   * yet, nothing is confirmed.
   */
  async function saveAsDraft() {
    setProblem(null);
    setSavingDraft(true);
    try {
      const { draftId, version } = draft.current();
      const unresolved =
        draftId && version ? draft.keptSubmit(draftId, version) : null;
      if (unresolved && (await resolveKept(unresolved))) {
        o.onDone();
        return;
      }
      if (await draft.flush()) {
        router.push(MY_SUBMISSIONS);
        return;
      }
      // Asked to reload: that message says it all.
      if (!draft.conflicted()) setProblem(NOT_SAVED);
    } catch (err) {
      setProblem(failure(err, 'Your story is kept on this device.'));
    }
    setSavingDraft(false);
  }

  async function submit(again = false) {
    if (o.waiting) return;
    const chosen = draft.fields.themeIds;
    setBusy(true);
    setProblem(null);
    try {
      const saved = await draft.flush();
      const { draftId, version } = draft.current();
      if (!saved || !draftId || !version) {
        setProblem(NOT_SAVED);
        return;
      }
      // The submission being tried, kept by the draft (per person and draft, in this tab's
      // storage) across failures that leave its outcome unknown: no answer, an unreadable one,
      // or a server error. Trying again, after Back or a reload too, replays it, even if it went
      // through and the answer was lost (Codex #118). Settled after a definite refusal, or
      // replaced when the draft has changed. Its body (the sharing box's version) is kept with it.
      const tried = draft.beginSubmit(
        draftId,
        version,
        consent.offered && social && consent.sharing
          ? { version: consent.sharing.version }
          : undefined,
      );
      setKept(tried);
      const result = await calls.submit(
        tried.draftId,
        tried.version,
        tried.key,
        tried.share,
      );
      sent(draftId, result.version);
      o.onDone();
    } catch (err) {
      await notSubmitted(err, again, chosen);
    } finally {
      setBusy(false);
    }
  }

  /** The submission failed or was refused: settled if refused, and the page says why. */
  async function notSubmitted(err: unknown, again: boolean, chosen: string[]) {
    const { draftId } = draft.current();
    const changed = err instanceof StaleVersion || storyMoved(err);
    // Refused: nothing was submitted or shared; the box is the person's again.
    if (!outcomeUnknown(err) && !changed && draftId) settle(draftId);
    const restarting = restartWait(err);
    const which = agreementNeeded(err);
    if (
      err instanceof ApiUserProblem &&
      err.code === 'agreement_version_changed'
    ) {
      // A newer sharing consent was saved meanwhile: nothing was submitted. Its words, folded
      // with what changed behind the switch, and the box unticked; the old version is never sent
      // again.
      setSocial(false);
      setProblem(sharingChanged(await consent.renew()));
    } else if (which) {
      // A newer testimony consent (or terms) was saved while they wrote: agree, then come back.
      o.onAgreementNeeded(which);
    } else if (err instanceof StaleVersion && draftId) {
      await stale(draftId, again, chosen);
    } else if (changed && draftId) {
      await changedElsewhere(err, draftId, chosen);
    } else if (restarting !== undefined) {
      // The database restarting: named, with when to try again (Joel, 2026-11-09).
      setProblem(restartingProblem(err, restarting, 'Your story is saved.'));
    } else if (isSystemError(err)) {
      // On our side (no answer, a server error, a technical refusal): only the plain message
      // (Joel, 2026-11-09).
      setProblem(ourSideProblem(err, 'Your story is saved.'));
    } else if (err instanceof ApiUserProblem) {
      setProblem(
        refusalProblem(err, {
          limits: o.limits,
          format: draft.format,
          onEdit: o.onEdit,
          refreshLimits: o.refreshLimits,
          refreshThemes: o.refreshThemes,
          clearThemes: () => draft.update({ themeIds: [] }),
        }),
      );
    } else {
      setProblem('Your story couldn’t be submitted. Please try again.');
    }
  }

  /**
   * Changed elsewhere: the draft's one check (REQ-SAV-001, KC-24). Submitted again at the newer
   * version only when nothing the person wrote, chose or saw changed, and once. A 412 means this
   * submission wasn't made, so it's settled whatever the check finds. Refused again after the
   * check: ask to reload at once, with no second check.
   */
  async function stale(draftId: string, again: boolean, chosen: string[]) {
    if (again) {
      settle(draftId);
      draft.changedElsewhere();
      return;
    }
    const outcome = await draft.whenStale();
    settle(draftId);
    if (outcome === 'submitted') {
      o.onDone();
      return;
    }
    if (outcome === 'same') {
      await submit(true);
      return;
    }
    // Deleting a theme takes it off every draft carrying it, which moves the story's version
    // on: if a chosen theme has left the list, that's why, not another tab.
    const fresh =
      outcome === 'changed' && chosen.length > 0
        ? await o.refreshThemes()
        : null;
    if (fresh && themeGone(chosen, fresh)) {
      setProblem(chooseThemesAgain(THEMES_CHANGED, o.onEdit));
    }
    // The page asks to reload (the draft's message) either way.
  }

  /**
   * Already submitted (a submission whose answer was lost, then retried with another key):
   * "Thank you", not an error. Otherwise it changed elsewhere: check it again. The submission
   * stays kept until that read answers: if it fails, the outcome is unknown.
   */
  async function changedElsewhere(
    err: unknown,
    draftId: string,
    chosen: string[],
  ) {
    const editable = await draft
      .load(draftId)
      .catch((e: unknown) => ({ failed: e }));
    // Overtaken: another draft or a new story was opened meanwhile; this one is left as it is.
    if (editable === null) return;
    if (typeof editable !== 'boolean') {
      setProblem(failure(editable.failed, 'Your story is saved.'));
      return;
    }
    settle(draftId);
    if (!editable) {
      o.onDone();
      return;
    }
    // Deleting a theme takes it off every draft carrying it, which moves the story's version
    // on, so the submission comes back stale. If a chosen theme has left the list, that's
    // why, not another tab.
    const fresh =
      err instanceof StaleVersion && chosen.length > 0
        ? await o.refreshThemes()
        : null;
    if (fresh && themeGone(chosen, fresh)) {
      draft.update({ themeIds: [] });
      setProblem(chooseThemesAgain(THEMES_CHANGED, o.onEdit));
    } else {
      setProblem(
        'Your story was changed in another tab or window. Check it, then submit again.',
      );
    }
  }

  return {
    /** A submission whose outcome is unknown, kept to send again exactly as it was. */
    kept,
    social,
    setSocial,
    problem,
    busy,
    savingDraft,
    submit,
    saveAsDraft,
  };
}

/**
 * A newer sharing consent was saved while the person submitted: what to do, naming the version
 * now shown when it could be read (CL5).
 */
function sharingChanged(version: number | null): string {
  const which = version === null ? '' : ` to version ${version}`;
  return `We updated the social media sharing consent while you were writing, so your story wasn’t submitted yet. It’s saved. Tick the box again if you agree${which}, and submit.`;
}
