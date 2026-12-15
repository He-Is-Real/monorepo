'use client';

import { type ChangeEvent, type CompositionEvent, useRef } from 'react';
import { limitInsert, TITLE_MAX } from './share-api';

/**
 * The title box's value and events: at most TITLE_MAX characters, counted as api-user and the
 * database count them (an emoji is one). Like a native `maxLength`, a full title refuses only
 * what is typed or pasted, wherever the caret is, and the caret stays after what was kept. A word
 * being composed with an input method is left alone until it is chosen (`compositionend`), so a
 * character that fits is never cut while it is still being written.
 */
export function useTitleField(value: string, onValue: (title: string) => void) {
  /** The title before the composition began, while one is under way. */
  const composing = useRef<string | null>(null);
  const commit = (before: string, el: HTMLInputElement) => {
    const limited = limitInsert(before, el.value, el.selectionEnd, TITLE_MAX);
    if (limited.text !== el.value) {
      // Set here, so React finds the box already showing it and leaves the caret alone.
      el.value = limited.text;
      el.setSelectionRange(limited.caret, limited.caret);
    }
    onValue(limited.text);
  };
  return {
    value,
    onCompositionStart: () => {
      composing.current = value;
    },
    onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => {
      const before = composing.current ?? value;
      composing.current = null;
      commit(before, e.currentTarget);
    },
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      if (composing.current !== null) onValue(e.currentTarget.value);
      else commit(value, e.currentTarget);
    },
  };
}
