import { type RefObject, useCallback, useEffect } from 'react';
import { idOf } from './draft-known';
import { onSendNow, startAfresh, willTryAgain } from './draft-retry';
import { dirty, type Stored } from './draft-storage';

/** What the page shows and offers of the open draft's saves by themselves. */
export interface SavesByItself {
  /** The save that failed is tried again by itself soon (draft-retry.ts). */
  tryingAgain: boolean;
  /** "Try again": saves now, as the first of a new set of tries (REQ-SAV-010). */
  tryAgain: () => Promise<boolean>;
}

/**
 * Sends the open draft's kept changes by themselves when the browser says it is back online, or
 * when a failed save's next try is due (REQ-SAV-007, REQ-SAV-009; draft-retry.ts). It is the usual save (`flush`): it carries the version
 * (`If-Match`), so a story changed elsewhere meanwhile is refused and asks to reload
 * (REQ-SAV-001, REQ-SAV-006), never overwritten. Nothing is sent while asked to reload, or when
 * the server already has it all.
 *
 * A save already on its way was sent before the connection came back: if it gets no answer,
 * `resend` has it go once more (use-draft.ts), so the words never wait for another edit.
 */
export function useSaveByItself({
  owner,
  state,
  conflict,
  resend,
  flush,
}: {
  owner: string;
  state: RefObject<Stored>;
  conflict: RefObject<boolean>;
  resend: RefObject<boolean>;
  flush: () => Promise<boolean>;
}): SavesByItself {
  useEffect(() => {
    const back = () => {
      if (conflict.current || !dirty(state.current)) return;
      startAfresh(owner, idOf(owner, state.current));
      resend.current = true;
      void flush();
    };
    const stop = onSendNow((who, id) => {
      if (who !== owner || id !== idOf(owner, state.current)) return;
      if (!conflict.current && dirty(state.current)) void flush();
    });
    window.addEventListener('online', back);
    return () => {
      stop();
      window.removeEventListener('online', back);
    };
  }, [conflict, flush, owner, resend, state]);
  const tryAgain = useCallback(() => {
    startAfresh(owner, idOf(owner, state.current));
    return flush();
  }, [flush, owner, state]);
  const tryingAgain = willTryAgain(owner, idOf(owner, state.current));
  return { tryingAgain, tryAgain };
}
