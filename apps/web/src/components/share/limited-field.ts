'use client';

import {
  type ChangeEvent,
  type CompositionEvent,
  type FocusEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { limitInsert } from './share-api';

type TextBox = HTMLInputElement | HTMLTextAreaElement;

/**
 * A text box's value and events: at most `max` characters, counted as api-user and the database
 * count them (an emoji is one). Like a native `maxLength`, a full box refuses only what is typed
 * or pasted, wherever the caret is, and the caret stays after what was kept. A text already over
 * `max` (a lowered limit) can still be shortened.
 *
 * A word being composed with an input method stays in the box only (this hook's own state) until
 * it is chosen (`compositionend`, or leaving the box): it is never cut while still being written,
 * and the draft (so its autosave) never sees it, so a pause mid-word can't send a text over the
 * limit. Once chosen, the limit applies and the draft gets the text.
 *
 * The draft's text changing meanwhile (Reload's latest version arriving) ends the composition: the
 * box shows the new text, and the word begun on the old one never puts that back (REQ-SAV-006).
 */
export function useLimitedField<E extends TextBox = HTMLInputElement>(
  value: string,
  max: number,
  onValue: (text: string) => void,
) {
  /** What the box shows while a word is composed, and the draft's text when that began. */
  const [composed, setComposed] = useState<{
    from: string;
    text: string;
  } | null>(null);
  /** The draft's text when the composition began, while one is under way. */
  const before = useRef<string | null>(null);
  const commit = (from: string, el: E) => {
    const limited = limitInsert(from, el.value, el.selectionEnd, max);
    if (limited.text !== el.value) {
      // Set here, so React finds the box already showing it and leaves the caret alone.
      el.value = limited.text;
      el.setSelectionRange(limited.caret, limited.caret);
    }
    if (limited.text !== value) onValue(limited.text);
  };
  const finish = (el: E) => {
    const from = before.current;
    before.current = null;
    setComposed(null);
    if (from === value) commit(from, el);
  };
  // Its page hidden (Next keeps it) or gone mid-word: no `compositionend` may come, and what is
  // typed when it is shown again must not be taken for the same word.
  useEffect(
    () => () => {
      before.current = null;
      setComposed(null);
    },
    [],
  );
  return {
    value: composed?.from === value ? composed.text : value,
    onCompositionStart: (e: CompositionEvent<E>) => {
      before.current = value;
      setComposed({ from: value, text: e.currentTarget.value });
    },
    onCompositionEnd: (e: CompositionEvent<E>) => finish(e.currentTarget),
    onBlur: (e: FocusEvent<E>) => {
      if (before.current !== null) finish(e.currentTarget);
    },
    onChange: (e: ChangeEvent<E>) => {
      // A composition begun on a text since replaced is over: this is typed on the new one.
      if (before.current === value)
        setComposed({ from: value, text: e.currentTarget.value });
      else commit(value, e.currentTarget);
    },
  };
}
