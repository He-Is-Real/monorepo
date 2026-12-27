import { type MutableRefObject, useCallback, useRef } from 'react';

type Answer = Promise<boolean | null>;

/**
 * Reads of a draft to put on the page (`load`, use-draft.ts). One overtaken by a later read of the
 * same draft answers what that one does, once it has: the share page opening on a draft and the
 * page catching up with its last save (draft-catch-up.ts) both read it, and neither may go on
 * before it is on the page. Overtaken by anything else, a read answers null.
 */
export function useLastRead(intent: MutableRefObject<number>) {
  const last = useRef<{ id: string; intent: number; answer: Answer } | null>(
    null,
  );
  return useCallback(
    (id: string, read: (mine: number) => Answer): Answer => {
      const mine = ++intent.current;
      const answer = read(mine).then((got) => {
        const now = last.current;
        const later = now?.id === id && now.intent > mine;
        return got === null && later && now.intent === intent.current
          ? now.answer
          : got;
      });
      last.current = { id, intent: mine, answer };
      return answer;
    },
    [intent],
  );
}
