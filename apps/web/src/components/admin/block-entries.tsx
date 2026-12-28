'use client';

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { Button, ScrollBox, SearchBox, Text } from '@heisreal/web-ui';
import { useLimitedField } from '@/lib/limited-field';
import { BlockNoteField, blockNoteTooLong } from './block-note';

export type Kind = 'emails' | 'ips';

// Made once: making one for each of thousands of entries takes a good part of a second.
const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/London',
});
const day = (iso: string) => DAY.format(new Date(iso));

export interface Entry {
  value: string;
  addedBy: string | null;
  addedAt: string;
  note: string | null;
}

interface BlockEntryProps {
  kind: Kind;
  entry: Entry;
  /** Not among the entries on show, but its note is being edited, so what was typed is kept. */
  hidden: boolean;
  /** A change to this entry is on its way. */
  busy: boolean;
  onSaveNote: (kind: Kind, value: string, note: string) => Promise<boolean>;
  onRemove: (kind: Kind, value: string) => void;
  /** Its note's box opened or closed. */
  onEditing: (value: string, open: boolean) => void;
}

/** Whether nothing an entry shows or does changed: each change reads the whole list afresh. */
const sameEntry = (
  { entry: a, ...was }: BlockEntryProps,
  { entry: b, ...now }: BlockEntryProps,
) =>
  a.value === b.value &&
  a.note === b.note &&
  a.addedBy === b.addedBy &&
  a.addedAt === b.addedAt &&
  (Object.keys(now) as (keyof typeof now)[]).every((k) => was[k] === now[k]);

/**
 * One entry: the value, its note on its own line in full ("No note yet" without one),
 * who blocked it and when, then Edit note and Unblock. Thousands can be drawn, so one that hasn't
 * changed isn't drawn again (`sameEntry`).
 */
const BlockEntry = memo(function BlockEntry({
  kind,
  entry: e,
  hidden,
  busy,
  onSaveNote,
  onRemove,
  onEditing,
}: BlockEntryProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  const open = editing !== null;
  // Opening the box moves to it, and Cancel back to Edit note. Save moves to the page's notice.
  useEffect(() => {
    if (open) boxRef.current?.focus();
    else if (cancelled.current) editRef.current?.focus();
    cancelled.current = false;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    onEditing(e.value, true);
    return () => onEditing(e.value, false);
  }, [open, e.value, onEditing]);
  return (
    <li className="space-y-3 py-4" hidden={hidden} data-blocked={e.value}>
      <div className="min-w-0 space-y-1">
        <Text weight="bold" className="[overflow-wrap:anywhere]">
          {e.value}
        </Text>
        {editing === null &&
          (e.note ? (
            <p
              className="whitespace-pre-line [overflow-wrap:anywhere]"
              data-block-note=""
            >
              {e.note}
            </p>
          ) : (
            <Text tone="quiet" italic data-block-note-empty="">
              No note yet
            </Text>
          ))}
        <Text size="small" tone="quiet" className="[overflow-wrap:anywhere]">
          Blocked {e.addedBy ? `by ${e.addedBy} ` : ''}on {day(e.addedAt)}.
        </Text>
      </div>
      {editing !== null ? (
        <form
          className="space-y-3"
          aria-label={`Edit the note on ${e.value}`}
          onSubmit={(event) => {
            event.preventDefault();
            if (blockNoteTooLong(editing)) return;
            void onSaveNote(kind, e.value, editing).then(
              (ok) => ok && setEditing(null),
            );
          }}
        >
          <BlockNoteField
            value={editing}
            onChange={setEditing}
            textareaRef={boxRef}
          />
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="submit" wrap disabled={busy}>
              Save
            </Button>
            <Button
              type="button"
              variant="outline"
              wrap
              disabled={busy}
              onClick={() => {
                cancelled.current = true;
                setEditing(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            ref={editRef}
            type="button"
            variant="outline"
            wrap
            disabled={busy}
            // Starts with its visible words (WCAG 2.5.3, label in name).
            aria-label={`Edit note on ${e.value}`}
            onClick={() => setEditing(e.note ?? '')}
          >
            Edit note
          </Button>
          <Button
            type="button"
            variant="outline"
            wrap
            disabled={busy}
            aria-label={`Unblock ${e.value}`}
            onClick={() => onRemove(kind, e.value)}
          >
            Unblock
          </Button>
        </div>
      )}
    </li>
  );
}, sameEntry);

/** What each list holds, in its words. */
const WORDS = {
  emails: { many: 'emails', box: 'Blocked emails' },
  ips: { many: 'IP addresses', box: 'Blocked IP addresses' },
};

/** Whether `search` (lower-case) is in the email or address, its note or who blocked it. */
const matches = (e: Entry, search: string) =>
  [e.value, e.note, e.addedBy].some((text) =>
    text?.toLowerCase().includes(search),
  );

/** How many entries the box draws at first, and how many more each time its end comes near. */
const BATCH = 50;

/**
 * One list's search, then its entries, newest first, in a box that scrolls inside itself so
 * thousands of entries never make a long page. The browser searches: api-admin sends every
 * entry at once. It draws them in batches, as the box is scrolled or by "Show more" after the last
 * one drawn: thousands at once freeze the page for seconds. The button is for the keyboard and
 * screen readers, which can reach the last entry drawn without a scroll the page has noticed.
 * `added` changes when something is blocked: the box goes back to its top, where the new entry is.
 */
export const BlockEntries = memo(function BlockEntries({
  kind,
  entries,
  search,
  busy,
  added,
  onSearch,
  onSaveNote,
  onRemove,
}: {
  kind: Kind;
  entries: Entry[];
  /** The search in force, from the page's address. */
  search: string;
  /** The email or address a change is on its way for, if any. */
  busy: string | null;
  added: number;
  onSearch: (kind: Kind, search: string) => void;
  onSaveNote: (kind: Kind, value: string, note: string) => Promise<boolean>;
  onRemove: (kind: Kind, value: string) => void;
}) {
  const boxRef = useRef<HTMLElement>(null);
  const [drawn, setDrawn] = useState(BATCH);
  const moreRef = useRef<HTMLButtonElement>(null);
  // The place in the list "Show more" moves to: the first entry it draws.
  const focusFrom = useRef<number | null>(null);
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setDrawn(BATCH);
    if (boxRef.current) boxRef.current.scrollTop = 0;
  }, [added, search]);
  useEffect(() => {
    if (focusFrom.current === null) return;
    boxRef.current
      ?.querySelectorAll('li:not([hidden])')
      [focusFrom.current]?.querySelector<HTMLElement>('button, textarea')
      ?.focus();
    focusFrom.current = null;
  }, [drawn]);
  const onEditing = useCallback(
    (value: string, open: boolean) =>
      setEditing((was) => {
        const now = new Set(was);
        if (open) now.add(value);
        else now.delete(value);
        return now;
      }),
    [],
  );

  const needle = search.toLowerCase();
  const found = useMemo(
    () => entries.filter((e) => matches(e, needle)),
    [entries, needle],
  );
  const shown = new Set(found.slice(0, drawn));
  const { many, box } = WORDS[kind];
  return (
    <>
      <div>
        <BlockSearch
          label={`Search ${many}`}
          search={search}
          added={added}
          onSearch={(text) => onSearch(kind, text)}
        />
        <Text
          role="status"
          size="small"
          tone="quiet"
          className="[overflow-wrap:anywhere] not-empty:mt-2"
          data-block-matches=""
        >
          {search &&
            (found.length === 0
              ? `No ${many} match “${search}”.`
              : `Showing ${found.length.toLocaleString('en-GB')} of ${entries.length.toLocaleString('en-GB')} ${many} for “${search}”.`)}
        </Text>
      </div>
      {/* The scroll padding keeps a focused button's outline clear of the box's edge. */}
      <ScrollBox
        ref={boxRef}
        label={box}
        hidden={found.length === 0}
        className="scroll-py-3"
        onScroll={({ currentTarget: el }) => {
          const below = el.scrollHeight - el.scrollTop - el.clientHeight;
          // Never while "Show more" has the focus: the new entries would land before it, and Tab
          // would pass them by. At once (flushSync), so the focus can't get there in between.
          if (
            drawn < found.length &&
            below < 2 * el.clientHeight &&
            document.activeElement !== moreRef.current
          )
            flushSync(() => setDrawn(drawn + BATCH));
        }}
      >
        {/* While a change is on its way nothing in the list can be pressed. One attribute for them
            all: greying out thousands of buttons one by one freezes the page for seconds. */}
        <div inert={busy !== null}>
          <ul className="divide-y divide-border">
            {entries
              .filter((e) => shown.has(e) || editing.has(e.value))
              .map((e) => (
                <BlockEntry
                  key={e.value}
                  kind={kind}
                  entry={e}
                  hidden={!shown.has(e)}
                  busy={busy === e.value}
                  onSaveNote={onSaveNote}
                  onRemove={onRemove}
                  onEditing={onEditing}
                />
              ))}
          </ul>
          {drawn < found.length && (
            <div className="border-t border-border pt-4">
              <Button
                ref={moreRef}
                type="button"
                variant="outline"
                wrap
                onClick={() => {
                  focusFrom.current = drawn;
                  setDrawn(drawn + BATCH);
                }}
              >
                Show more {many}
              </Button>
            </div>
          )}
        </div>
      </ScrollBox>
    </>
  );
});

/** A search's limit, in characters: the longest email there can be. */
export const SEARCH_MAX = 254;

/**
 * A list's search box: sent with Enter or the magnifier; an empty one shows everything. It shows the
 * search in force, so Back changes its words too, and what was typed goes once something is blocked.
 */
function BlockSearch({
  label,
  search,
  added,
  onSearch,
}: {
  label: string;
  search: string;
  added: number;
  onSearch: (search: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState(search);
  const field = useLimitedField(text, SEARCH_MAX, setText);
  useEffect(() => setText(search), [search, added]);
  return (
    <form
      role="search"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(text.trim());
      }}
    >
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <SearchBox
        id={id}
        {...field}
        placeholder={`${label}…`}
        autoComplete="off"
        spellCheck={false}
      />
    </form>
  );
}
