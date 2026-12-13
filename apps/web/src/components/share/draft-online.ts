import { type RefObject, useEffect } from 'react';
import { dirty, type Stored } from './draft-storage';

/**
 * Sends the open draft's kept changes by themselves when the browser says it is back online
 * (REQ-SAV-007, DH1 B step 2). It is the usual save (`flush`): it carries the version
 * (`If-Match`), so a story changed elsewhere meanwhile is refused and asks to reload
 * (REQ-SAV-001, REQ-SAV-006), never overwritten. Nothing is sent while asked to reload, or when
 * the server already has it all.
 *
 * A save already on its way was sent before the connection came back: if it gets no answer,
 * `resend` has it go once more (use-draft.ts), so the words never wait for another edit.
 */
export function useSaveWhenOnline({
  state,
  conflict,
  resend,
  flush,
}: {
  state: RefObject<Stored>;
  conflict: RefObject<boolean>;
  resend: RefObject<boolean>;
  flush: () => Promise<boolean>;
}) {
  useEffect(() => {
    const back = () => {
      if (conflict.current || !dirty(state.current)) return;
      resend.current = true;
      void flush();
    };
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [conflict, flush, resend, state]);
}
