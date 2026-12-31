import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
} from 'react';
import { type Asked, storyAgreed } from '@/lib/agreements';
import type { Account } from '@/lib/api-user';
import type {
  MyStory,
  ShareApi,
  SubmissionLimits,
  ThemeCategory,
} from './share-api';
import type { Step } from './share-steps';

/**
 * The step a draft opens at, from what `draft.load` answered: its upload or writing step (the
 * Title step when a video or audio story has no title), "Thank you" when it was submitted
 * meanwhile, or none when the load was overtaken (`null`).
 */
export const openAt = (
  editable: boolean | null,
  needsTitle: boolean,
): Step | null => {
  if (editable === null) return null;
  if (!editable) return 'done';
  return needsTitle ? 'title' : 'write';
};

/**
 * The step the address's draft opens at once read. A save refused meanwhile until the person
 * agrees keeps the consent step (`asked`: where to go back to after it), then opens the draft.
 */
export const stepOnceRead = (
  editable: boolean | null,
  needsTitle: boolean,
  asked: { current: Step | null },
): Step | null => {
  const next = openAt(editable, needsTitle);
  if (!editable || !asked.current) return next;
  asked.current = next;
  return 'consent';
};

/** What the share page has read, and whether it can show yet. */
export type Loaded =
  | { state: 'loading' }
  | { state: 'failed' }
  | {
      state: 'ready';
      account: Account;
      limits: SubmissionLimits;
      themes: ThemeCategory[];
      drafts: MyStory[];
      askConsent: boolean;
      /** What the consent step asks for: kept once agreed, so the step stays while a draft opens. */
      asking: Asked[];
      /**
       * The address's draft is still being read: "Loading" stays, so the first step never shows
       * before the draft (REQ-SHR-171). What is read again meanwhile (limits, themes, the
       * account) is kept, as it is once the page shows.
       */
      opening: boolean;
    };

/** The draft the address names (?draft=…), if any. */
export const draftInAddress = () =>
  new URLSearchParams(window.location.search).get('draft');

/** Names draft `id` in the address, so a reload resumes it; null: no draft. */
export function nameInAddress(id: string | null) {
  if (draftInAddress() === id) return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('draft', id);
  else url.searchParams.delete('draft');
  window.history.replaceState(window.history.state, '', url);
}

/**
 * What a visit with a draft in the address (`id`) starts with: the consent step when the latest
 * testimony consent or sharing principles aren't agreed, else the draft. Null: no draft, or the
 * terms of use come first.
 */
export const resumeWith = (id: string | null, account: Account) => {
  if (!id || !account.termsOfUse.upToDate) return null;
  return storyAgreed(account) ? 'draft' : 'consent';
};

/** The address's draft has been read (or isn't there): the page shows. */
export const opened = (l: Loaded): Loaded =>
  l.state === 'ready' ? { ...l, opening: false } : l;

/** "Loading" shows: nothing is read yet, or the address's draft isn't. */
export const isLoading = (l: Loaded) =>
  l.state === 'loading' || (l.state === 'ready' && l.opening);

/** Reads the limits and the open drafts again when they may have changed; answers how to. */
export function useRefreshedLimits({
  calls,
  step,
  moved,
  draftId,
  loaded,
  setLoaded,
}: {
  calls: ShareApi;
  step: Step;
  /** The person has moved between steps since the visit began. */
  moved: RefObject<boolean>;
  /** The open draft's id (null: not created yet). */
  draftId: string | null;
  loaded: Loaded;
  setLoaded: Dispatch<SetStateAction<Loaded>>;
}) {
  // After an upload is counted, and back on Choose: the numbers shown and the drafts listed
  // follow together, so a draft this tab made is offered to carry on even when it filled the
  // open drafts (the old ones stay if this fails).
  const refreshLimits = useCallback(
    () =>
      void Promise.all([calls.limits(), calls.openDrafts()])
        .then(([limits, drafts]) =>
          setLoaded((l) =>
            l.state === 'ready' ? { ...l, limits, drafts } : l,
          ),
        )
        .catch(() => undefined),
    [calls],
  );
  useEffect(() => {
    if (step === 'choose' && moved.current) refreshLimits();
  }, [step, refreshLimits]);

  // A story not created yet, sent by itself on the first step (REQ-SAV-010): listed, to carry on.
  const listed =
    loaded.state !== 'ready' ||
    !draftId ||
    loaded.drafts.some((d) => d.id === draftId);
  useEffect(() => {
    if (step === 'choose' && !listed) refreshLimits();
  }, [step, listed, refreshLimits]);
  return refreshLimits;
}
