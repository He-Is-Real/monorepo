import { useCallback, useMemo } from 'react';
import {
  beginSubmit,
  keptSubmit,
  settleSubmit,
  type SubmitAttempt,
} from './draft-storage';
import type { SocialMediaSharing } from './share-api';

/** The draft's submission attempts kept in this tab (draft-storage.ts), for `owner`. */
export function useSubmitAttempts(owner: string) {
  const kept = useCallback(
    (draftId: string, version: number): SubmitAttempt | null =>
      keptSubmit(owner, draftId, version),
    [owner],
  );
  const begin = useCallback(
    (draftId: string, version: number, share?: SocialMediaSharing) =>
      beginSubmit(owner, draftId, version, share),
    [owner],
  );
  const settle = useCallback(
    (draftId: string) => settleSubmit(owner, draftId),
    [owner],
  );
  return useMemo(
    () => ({ beginSubmit: begin, keptSubmit: kept, settleSubmit: settle }),
    [begin, kept, settle],
  );
}
