'use client';

import {
  type ChangeEvent,
  type CompositionEvent,
  useRef,
  useState,
} from 'react';
import { limitInsert, TITLE_MAX } from './share-api';

/**
 * The title box's value and events: at most TITLE_MAX characters, counted as api-user and the
 * database count them (an emoji is one). Like a native `maxLength`, a full title refuses only
 * what is typed or pasted, wherever the caret is, and the caret stays after what was kept.
 *
 * A word being composed with an input method stays in the box only (this hook's own state) until
 * it is chosen (`compositionend`): it is never cut while still being written, and the draft (so
 * its autosave) never sees it, so a pause mid-word can't send a title over the limit. Once chosen,
 * the limit applies and the draft gets the title.
 */
export function useTitleField(value: string, onValue: (title: string) => void) {
  /** What the box shows while a word is composed; null otherwise. */
  const [composed, setComposed] = useState<string | null>(null);
  /** The draft's title when the composition began, while one is under way. */
  const before = useRef<string | null>(null);
  const commit = (from: string, el: HTMLInputElement) => {
    const limited = limitInsert(from, el.value, el.selectionEnd, TITLE_MAX);
    if (limited.text !== el.value) {
      // Set here, so React finds the box already showing it and leaves the caret alone.
      el.value = limited.text;
      el.setSelectionRange(limited.caret, limited.caret);
    }
    if (limited.text !== value) onValue(limited.text);
  };
  return {
    value: composed ?? value,
    onCompositionStart: (e: CompositionEvent<HTMLInputElement>) => {
      before.current = value;
      setComposed(e.currentTarget.value);
    },
    onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => {
      const from = before.current ?? value;
      before.current = null;
      setComposed(null);
      commit(from, e.currentTarget);
    },
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      if (before.current !== null || (e.nativeEvent as InputEvent).isComposing)
        setComposed(e.currentTarget.value);
      else commit(value, e.currentTarget);
    },
  };
}
