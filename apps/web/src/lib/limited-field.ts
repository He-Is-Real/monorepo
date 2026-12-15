'use client';

import {
  type ChangeEvent,
  type CompositionEvent,
  type FocusEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

/** In characters (Unicode code points), as our APIs and the database count: an emoji is one. */
const lengthOf = (text: string) => [...text].length;

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/**
 * An edit (`before` became `after`, the caret now at `caret`) limited to `max` characters, as a
 * native `maxLength` limits it but counting characters: only what was typed or pasted is cut,
 * never the words outside it, and the caret ends after what was kept. The inserted part is the
 * text before the caret that wasn't there before; what follows the caret is kept as it was.
 * Without a caret, the inserted part is what lies between the common start and end.
 */
export function limitInsert(
  before: string,
  after: string,
  caret: number | null,
  max: number,
): { text: string; caret: number } {
  const end = caret ?? after.length;
  if (lengthOf(after) <= max) return { text: after, caret: end };
  // What follows the inserted part: everything after the caret, if `before` ends with it.
  let suffix = after.length - end;
  if (caret === null || !before.endsWith(after.slice(end))) {
    suffix = 0;
    const most = Math.min(before.length, after.length);
    while (
      suffix < most &&
      before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
    )
      suffix++;
  }
  let prefix = 0;
  const most = Math.min(before.length, after.length) - suffix;
  while (prefix < most && before[prefix] === after[prefix]) prefix++;
  // Never split an emoji's two UTF-16 halves.
  if (prefix > 0 && isHigh(after.charCodeAt(prefix - 1))) prefix--;
  if (suffix > 0 && isLow(after.charCodeAt(after.length - suffix))) suffix--;
  const kept = before.slice(0, prefix) + before.slice(before.length - suffix);
  const inserted = [...after.slice(prefix, after.length - suffix)]
    .slice(0, Math.max(0, max - lengthOf(kept)))
    .join('');
  return {
    text:
      before.slice(0, prefix) + inserted + before.slice(before.length - suffix),
    caret: prefix + inserted.length,
  };
}

type TextBox = HTMLInputElement | HTMLTextAreaElement;

/**
 * A text as its box gives it back: a text area turns every line break into `\n`, and a one-line
 * box takes them out. A stored text can hold Windows ones (`\r\n`), so an edit is compared with
 * this, or each break would look like part of what was typed.
 */
const inBox = (el: TextBox, text: string) =>
  el instanceof HTMLTextAreaElement
    ? text.replace(/\r\n?/g, '\n')
    : text.replace(/[\r\n]/g, '');

/**
 * A text box's value and events: at most `max` characters, counted as our APIs and the database
 * count them (an emoji is one). Like a native `maxLength`, a full box refuses only what is typed
 * or pasted, wherever the caret is, and the caret stays after what was kept. A text already over
 * `max` (a lowered limit) can still be shortened.
 *
 * The text is the page's: a Share draft's ("the draft" below), a moderator's note, a search.
 *
 * A word being composed with an input method stays in the box only (this hook's own state) until
 * it is chosen (`compositionend`, or leaving the box): it is never cut while still being written,
 * and the draft (so its autosave) never sees it, so a pause mid-word can't send a text over the
 * limit. Once chosen, the limit applies and the draft gets the text.
 *
 * The draft's text changing meanwhile (Reload's latest version arriving) replaces the word too: the
 * box shows the new text at once, and all that still comes from that composition is ignored until
 * it ends, so it never puts the old text back (REQ-SAV-006). Chromium ends it by itself then; a
 * `compositionstart` after that is a new word, typed on the new text.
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
  const commit = (el: E) => {
    const from = inBox(el, value);
    const limited = limitInsert(from, el.value, el.selectionEnd, max);
    if (limited.text !== el.value) {
      // Set here, so React finds the box already showing it and leaves the caret alone.
      el.value = limited.text;
      el.setSelectionRange(limited.caret, limited.caret);
    }
    if (limited.text !== from) onValue(limited.text);
  };
  const finish = (el: E) => {
    const from = before.current;
    if (from === null) return;
    before.current = null;
    setComposed(null);
    if (from === value) commit(el);
    // Replaced meanwhile: whatever the composition left in the box goes.
    else el.value = value;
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
    onBlur: (e: FocusEvent<E>) => finish(e.currentTarget),
    onChange: (e: ChangeEvent<E>) => {
      if (before.current === value) {
        setComposed({ from: value, text: e.currentTarget.value });
        return;
      }
      if (before.current !== null) {
        // Still the composition begun on a text since replaced: React puts the new text back.
        if ((e.nativeEvent as InputEvent).isComposing) return;
        // Typed outside it: it ended without saying so.
        before.current = null;
      }
      commit(e.currentTarget);
    },
  };
}
