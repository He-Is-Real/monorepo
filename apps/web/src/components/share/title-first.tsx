import { createContext, useContext } from 'react';
import { Text } from '@heisreal/web-ui';

/**
 * REQ-SHR-179: while a video or audio story has no title, whatever starts something new on its
 * upload step is greyed out, and one line says why. The step gives this context whether it waits;
 * a written story gives none, so nothing waits there.
 */
export const TitleFirst = createContext(false);

/** The title field's id, on every kind of story. */
export const TITLE_ID = 'story-title';

/** The line's id: it describes each control that waits, and the title itself, as Tab skips the rest. */
export const TITLE_FIRST = 'title-first';

/** Whether a control waits for the title, and the id of the line that says so (`aria-describedby`). */
export function useTitleFirst() {
  const waits = useContext(TitleFirst);
  return { waits, why: waits ? TITLE_FIRST : undefined };
}

/** Why the step waits. Not a live region: it is read with the title and with what waits. */
export function TitleFirstLine() {
  if (!useContext(TitleFirst)) return null;
  return (
    <Text id={TITLE_FIRST} className="mb-3">
      Give your story a title first.
    </Text>
  );
}
