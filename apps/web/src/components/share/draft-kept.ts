import { useCallback, useEffect, useMemo, useState } from 'react';
import { PREFIX, setShareItem, type ShareHold } from '@/lib/share-storage';
import { normalise, sameField, type StoryFields } from './share-api';

/**
 * "Your unsaved changes" (REQ-SAV-006, DH8): when a person reloads their own draft after a save
 * was refused as changed elsewhere, the latest version goes on the page and the title and text
 * this tab had not saved are kept here, in the tab's sessionStorage under the draft's id, until
 * the person presses Discard or the story is sent. They are never written to the story: only
 * the person copies them back. Never logged: they are the person's own words.
 */

/** The typed fields the owner named for the panel: the title and the story's text. */
export type KeptField = 'title' | 'body';
const TYPED: KeptField[] = ['title', 'body'];

export interface KeptChange {
  field: KeptField;
  /** As the person typed it. */
  text: string;
}

const KEY = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:kept:${draftId}`;

export function readKept(owner: string, draftId: string): KeptChange[] {
  try {
    const raw = window.sessionStorage.getItem(KEY(owner, draftId));
    const kept = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(kept)
      ? kept.filter(
          (k): k is KeptChange =>
            TYPED.includes(k?.field) && typeof k?.text === 'string',
        )
      : [];
  } catch {
    return []; // storage blocked or garbled
  }
}

/** Storage blocked, or the person forgotten: the panel still shows them until the page goes. */
function writeKept(hold: ShareHold, draftId: string, kept: KeptChange[]) {
  setShareItem(hold, KEY(hold.owner, draftId), JSON.stringify(kept));
}

export function removeKept(owner: string, draftId: string) {
  try {
    window.sessionStorage.removeItem(KEY(owner, draftId));
  } catch {
    // nothing to do
  }
}

/**
 * The typed fields where this tab had words the server never got (`local` differs from what was
 * last `saved`), leaving out any now the same as the `latest` version anyway.
 */
export function unsavedOf(
  local: StoryFields,
  saved: StoryFields,
  latest: StoryFields,
): KeptChange[] {
  const typed = normalise(local);
  return TYPED.filter(
    (f) =>
      local[f].trim() !== '' &&
      !sameField(typed, saved, f) &&
      !sameField(typed, latest, f),
  ).map((field) => ({ field, text: local[field] }));
}

/**
 * Keeps in draft `id`'s "Your unsaved changes" what `draft` (this tab's copy) had not saved and
 * `latest` doesn't already say; each Reload adds, nothing kept is replaced. Answers them all.
 */
export function keepUnsaved(
  hold: ShareHold,
  id: string,
  draft: { local: StoryFields; saved: StoryFields },
  latest: StoryFields,
): KeptChange[] | null {
  const more = unsavedOf(draft.local, draft.saved, latest);
  if (more.length === 0) return null;
  const all = readKept(hold.owner, id);
  for (const m of more) {
    if (!all.some((k) => k.field === m.field && k.text === m.text)) {
      all.push(m);
    }
  }
  writeKept(hold, id, all);
  return all;
}

export interface KeptChanges {
  /** The open draft's kept words, oldest first. */
  changes: KeptChange[];
  /**
   * On Reload: keeps what `draft` (this tab's copy) had not saved and `latest` doesn't already
   * say. Each Reload adds; nothing kept is replaced.
   */
  keep: (
    hold: ShareHold,
    id: string,
    draft: { local: StoryFields; saved: StoryFields },
    latest: StoryFields,
  ) => void;
  /** The person pressed Discard. */
  discard: () => void;
}

/** "Your unsaved changes" of the draft open now (`draftId`). */
export function useKeptChanges(
  owner: string,
  draftId: string | null,
): KeptChanges {
  const [changes, setChanges] = useState<KeptChange[]>([]);
  useEffect(() => {
    setChanges(draftId ? readKept(owner, draftId) : []);
  }, [owner, draftId]);

  const keep = useCallback<KeptChanges['keep']>((hold, id, draft, latest) => {
    const all = keepUnsaved(hold, id, draft, latest);
    if (all) setChanges(all);
  }, []);

  const discard = useCallback(() => {
    if (draftId) removeKept(owner, draftId);
    setChanges([]);
  }, [owner, draftId]);

  return useMemo(() => ({ changes, keep, discard }), [changes, keep, discard]);
}
