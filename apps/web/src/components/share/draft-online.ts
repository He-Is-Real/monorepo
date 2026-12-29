import { type RefObject, useCallback, useEffect } from 'react';
import { idOf } from './draft-known';
import {
  isRefused,
  lastFailure,
  onSendNow,
  personActed,
  startAfresh,
  willTryAgain,
} from './draft-retry';
import { refusedMessage } from './draft-save';
import { dirty, type Stored } from './draft-storage';
import type { SaveStatus } from './draft-types';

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
    /** Nothing refused goes until the person acts (REQ-ERR-038). */
    const mayGo = () =>
      !conflict.current &&
      dirty(state.current) &&
      !isRefused(owner, idOf(owner, state.current));
    const back = () => {
      if (!mayGo()) return;
      startAfresh(owner, idOf(owner, state.current));
      resend.current = true;
      void flush();
    };
    const stop = onSendNow((who, id) => {
      if (who !== owner || id !== idOf(owner, state.current)) return;
      if (mayGo()) void flush();
    });
    window.addEventListener('online', back);
    return () => {
      stop();
      window.removeEventListener('online', back);
    };
  }, [conflict, flush, owner, resend, state]);
  const tryAgain = useCallback(() => {
    personActed(owner, idOf(owner, state.current));
    return flush();
  }, [flush, owner, state]);
  const tryingAgain = willTryAgain(owner, idOf(owner, state.current));
  return { tryingAgain, tryAgain };
}

/**
 * A save nobody asked for. Words refused wait for the person, saying so (REQ-ERR-038). So do words
 * whose last try failed, or for their next try's own time (REQ-SAV-009): the failure shows as the
 * page's own.
 */
export function useFlushByItself({
  owner,
  state,
  flush,
  setStatus,
  setError,
  showFailure,
}: {
  owner: string;
  state: RefObject<Stored>;
  flush: () => Promise<boolean>;
  showFailure: (err: unknown) => void;
  setStatus: (status: SaveStatus) => void;
  setError: (message: string) => void;
}): () => Promise<boolean> {
  return useCallback(() => {
    const id = idOf(owner, state.current);
    const failed = lastFailure(owner, id);
    if (isRefused(owner, id)) {
      setStatus('error');
      setError(refusedMessage(failed));
    } else if (failed !== undefined) showFailure(failed);
    else return flush();
    return Promise.resolve(false);
  }, [flush, owner, setError, setStatus, showFailure, state]);
}
