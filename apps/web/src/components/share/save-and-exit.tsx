import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Text, textVariants } from '@heisreal/web-ui';
import { problemText } from '@/lib/try-again-later';
import { useOffline } from '@/components/offline/offline-line';
import { ErrorReference } from '@/components/errors/error-reference';
import { DraftConflict } from './draft-conflict';
import { Actions, primary, secondary } from './step-layout';
import type { PictureGate } from './story-picture';
import { canCreate, type Draft } from './use-draft';

/** Where "Save Draft and Exit" goes: My submissions, which lists the draft (Joel, 2026-11-14). */
export const MY_SUBMISSIONS = '/account#my-submissions';

/**
 * "Save Draft and Exit" (Joel, 2026-11-14 and 2026-11-22: people needn't write their story in one go): waits for the
 * draft's save, then goes to My submissions, where the draft is listed to carry on with. No draft
 * yet and nothing in the fields (text brought back after a reload counts): nothing to save, so it
 * just goes. A draft that can't be saved yet (no
 * title, or no text for a written story) or whose save failed stays here, saying why. A picture
 * still uploading is waited for (leaving would stop it); a video or audio file carries on where it
 * stopped when the person comes back to it.
 */
export function useSaveAndExit(draft: Draft, picture?: PictureGate) {
  const router = useRouter();
  const [exiting, setExiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Saved since, by itself or by another press: it no longer holds.
  useEffect(() => {
    if (draft.status === 'saved') setProblem(null);
  }, [draft.status]);
  async function saveAndExit() {
    setProblem(null);
    if (picture?.uploading()) return;
    const { title, body } = draft.fields;
    if (!draft.current().draftId && !title && !body) {
      router.push(MY_SUBMISSIONS);
      return;
    }
    setExiting(true);
    const saved = await draft.flush();
    if (saved && !picture?.uploading()) {
      router.push(MY_SUBMISSIONS);
      return;
    }
    setExiting(false);
    if (saved) return;
    if (!draft.current().draftId && !canCreate(draft.fields, draft.format)) {
      setProblem(
        draft.format === 'written'
          ? 'Add a title and some of your story first, so it can be saved as a draft.'
          : 'Add a title first, so your story can be saved as a draft.',
      );
    } else if (!draft.conflicted()) {
      setProblem('Your latest changes aren’t saved yet. Please try again.');
    }
  }
  return { exiting, problem, saveAndExit };
}

export type SaveAndExit = ReturnType<typeof useSaveAndExit>;

/**
 * The "Save Draft and Exit" button (useSaveAndExit; Joel, 2026-11-22): it carries autosave's
 * state itself. "Saving…" and greyed while a save is under way (autosave's or its own), "Save
 * Draft and Exit" once ready. Sits right of Back in the step's buttons.
 */
export function SaveAndExitButton({
  exit,
  saving = false,
  disabled,
}: {
  exit: { exiting: boolean; saveAndExit: () => unknown };
  saving?: boolean;
  disabled?: boolean;
}) {
  const busy = saving || exit.exiting;
  return (
    <button
      type="button"
      className={secondary}
      disabled={disabled || busy}
      onClick={() => void exit.saveAndExit()}
    >
      {busy ? 'Saving…' : 'Save Draft and Exit'}
    </button>
  );
}

/**
 * A step's buttons: Back with "Save Draft and Exit" right of it, Continue on the far right
 * (Joel, 2026-11-22). Phones stack them, Continue on top.
 */
export function StepActions({
  draft,
  exit,
  onBack,
  continueOff = false,
}: {
  draft: Draft;
  exit: SaveAndExit;
  onBack: () => void;
  /** Continue is greyed out (BR19: a recording not yet uploaded; REQ-SHR-193: no title). */
  continueOff?: boolean;
}) {
  return (
    <Actions>
      <div className="flex flex-col-reverse gap-3 sm:flex-row">
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
        <SaveAndExitButton exit={exit} saving={draft.status === 'saving'} />
      </div>
      <button type="submit" className={primary} disabled={continueOff}>
        Continue
      </button>
    </Actions>
  );
}

/** After the last try, or a refusal on our side: the person's "Try again" sends it. */
export const NOT_SAVED = 'Not saved yet.';

/** What happens next to words a failed save left unsaved (REQ-ERR-047, REQ-ERR-049). */
export const nextText = (tryingAgain: boolean, offline: boolean): string =>
  offline
    ? 'Not saved yet. It will save when you’re back online.'
    : tryingAgain
      ? 'Not saved yet. We’ll try again shortly.'
      : NOT_SAVED;

/** What autosave is doing, in words, for each of the draft's states. */
function saveText(draft: Draft, next: string): string {
  const text: Record<string, string> = {
    idle: '',
    // On the Title step, only while there is no title: a phone's keyboard hands its word over as a
    // button is pressed, and this line coming in then would move the button from under the finger.
    unsaved:
      draft.format === 'written'
        ? 'Not saved yet. It will save once it has a title and some text.'
        : canCreate(draft.fields, draft.format)
          ? ''
          : 'Not saved yet. It will save once it has a title.',
    saving: 'Saving…',
    saved: 'Draft saved',
    offline: problemText(draft.noAnswer, next),
    conflict: '',
    // With a reference, it failed on our side; a refusal of the person's input says it all.
    error: draft.errorReference
      ? problemText(false, next)
      : (draft.error ?? ''),
    submitted: '',
  };
  return text[draft.status];
}

/**
 * What autosave is doing, said plainly. "Saving…" and "Draft saved" (Joel, 2026-11-14) are now
 * shown in the "Save Draft and Exit" button (Joel, 2026-11-22), so here they're for screen
 * readers only; what needs the person's attention stays as text: not saved yet, offline,
 * an error or a conflict, and a problem with "Save Draft and Exit". One polite live region.
 */
export function SaveState({
  draft,
  exit,
}: {
  draft: Draft;
  exit: SaveAndExit;
}) {
  const next = nextText(draft.tryingAgain, useOffline());
  const text = saveText(draft, next);
  const quiet = draft.status === 'saving' || draft.status === 'saved' || !text;
  const failed = draft.status === 'offline' || draft.status === 'error';
  const left = next === NOT_SAVED && text.endsWith(next);
  return (
    <div className={quiet && !exit.problem ? '' : 'mt-3'}>
      <p
        role="status"
        data-save-state={draft.status}
        className={
          quiet
            ? 'sr-only'
            : textVariants({
                size: 'small',
                tone: draft.status === 'error' ? 'danger' : 'quiet',
              })
        }
      >
        {text}
      </p>
      {failed && draft.errorReference && (
        <ErrorReference reference={draft.errorReference} className="mt-1" />
      )}
      {exit.problem && (
        <Text role="alert" size="small" tone="danger" className="mt-2">
          {exit.problem}
        </Text>
      )}
      {failed && (
        <button
          type="button"
          className={`${secondary} mt-2`}
          onClick={() => void draft.tryAgain()}
        >
          {left ? 'Try again' : 'Try saving again'}
        </button>
      )}
      {draft.status === 'conflict' && <DraftConflict draft={draft} />}
    </div>
  );
}
