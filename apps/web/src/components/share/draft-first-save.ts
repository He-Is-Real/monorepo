import { type RefObject, useCallback, useRef } from 'react';
import { idOf } from './draft-known';
import { triesLeft } from './draft-retry';
import { canCreate } from './draft-save';
import { underway } from './draft-sends';
import { dirty, type Stored } from './draft-storage';
import { QUIET_MS } from './draft-unsent';

/** What a wait for a story's first save ended with (`beforeNew`). */
export type FirstSave =
  /** Saved in time: it is a draft now, put away as any other. */
  | 'saved'
  /** Failed, or not over in time: its words open again. */
  | 'open'
  /** The person went on meanwhile (typed, left the page, pressed again): nothing opens. */
  | 'overtaken';

/** Words complete enough to be saved as a draft, and not one yet. */
export const wholeButUnsaved = (s: Stored) =>
  !s.draftId && dirty(s) && canCreate(s.local, s.format);

/**
 * "Share my …" pressed while a story never saved is being sent, or still has a try to come
 * (REQ-SHR-172): the new story waits for that save, so the press gives the same result whenever
 * it is made. The save isn't stopped at the time limit: one answering later belongs to the words
 * open again (draft-save.ts), and changes nothing else.
 */
export function useFirstSave({
  owner,
  state,
  flush,
  others,
}: {
  owner: string;
  state: RefObject<Stored>;
  flush: () => Promise<boolean>;
  /** Waits for a send of the story the page didn't start; null: none (draft-catch-up.ts). */
  others: RefObject<() => Promise<void> | null>;
}) {
  const press = useRef(0);
  /** The person went on, or presses again: a wait under way opens nothing any more. */
  const moveOn = useCallback(() => void press.current++, []);

  const save = useCallback(async (): Promise<boolean> => {
    const other = others.current();
    if (other) {
      await other;
      // That send was the story's save: failed, it isn't sent once more here.
      if (idOf(owner, state.current) === null) return false;
    }
    return flush();
  }, [flush, others, owner, state]);

  /** Null: no such save to wait for. */
  const beforeNew = useCallback((): Promise<FirstSave> | null => {
    const mine = press.current;
    const id = idOf(owner, state.current);
    if (!wholeButUnsaved(state.current)) return null;
    if (!underway(owner, id) && !triesLeft(owner, id)) return null;
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), QUIET_MS);
    });
    return Promise.race([save(), limit]).then((ok) => {
      clearTimeout(timer);
      if (press.current !== mine) return 'overtaken';
      return ok ? 'saved' : 'open';
    });
  }, [owner, save, state]);

  return { beforeNew, moveOn };
}
