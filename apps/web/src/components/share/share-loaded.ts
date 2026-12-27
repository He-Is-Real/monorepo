import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
} from 'react';
import type { Account } from '@/lib/api-user';
import type {
  MyStory,
  ShareApi,
  SubmissionLimits,
  ThemeCategory,
} from './share-api';
import type { Step } from './share-steps';

/** What the share flow (share-flow.tsx) read from our server for this visit. */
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
    };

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
