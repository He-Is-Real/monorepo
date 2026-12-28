import { type MutableRefObject, useCallback, useRef } from 'react';

type Answer = Promise<boolean | null>;

/**
 * Reads of a draft to put on the page (`load`, use-draft.ts). An overtaken read answers null, and
 * whoever asked leaves the page to the later one. Only the share page opening on a draft asks to
 * `follow`: the page catching up with its last save (draft-catch-up.ts) reads the same draft, and
 * the opening then answers what that last read does, once it has.
 */
export function useLastRead(intent: MutableRefObject<number>) {
  const last = useRef<{ id: string; intent: number; answer: Answer } | null>(
    null,
  );
  return useCallback(
    (id: string, follow: boolean, read: (mine: number) => Answer): Answer => {
      const mine = ++intent.current;
      const answer = read(mine).then((got) => {
        const now = last.current;
        const later = now?.id === id && now.intent > mine;
        return follow && got === null && later && now.intent === intent.current
          ? now.answer
          : got;
      });
      last.current = { id, intent: mine, answer };
      return answer;
    },
    [intent],
  );
}
