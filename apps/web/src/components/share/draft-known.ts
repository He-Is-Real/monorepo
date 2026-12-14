import { readStored, type Stored } from './draft-storage';
import type { StoryFields } from './share-api';

/**
 * What this tab knows of each of a person's drafts, whichever part of it saved them: the share
 * page, the notice's Try again or a page's resend when back online (REQ-SAV-007). Next keeps a
 * page the person moved away from mounted but hidden (cacheComponents), so the share page can be
 * shown again with what it held before it was hidden. Before each save and when shown again it
 * goes on from what is known here (`reconcile`), never from what it held then (REQ-SAV-001).
 *
 * A draft keeps one identity for its whole life in this tab: a story not created yet is known by
 * its create key (one per story, REQ-SAV-003), and once created by the id its create answered.
 */

const createdAs = new Map<string, string>();
const latest = new Map<string, { version: number; saved: StoryFields }>();
const keyOf = (owner: string, id: string) => `${owner}\n${id}`;

/** The story first sent under `createKey` was created as draft `id`. */
export function noteCreated(owner: string, createKey: string, id: string) {
  createdAs.set(keyOf(owner, createKey), id);
}

/** Draft `id` is at `version` on our server, with `saved` (as this tab last saved or created it). */
export function noteSaved(
  owner: string,
  id: string,
  version: number,
  saved: StoryFields,
) {
  const was = latest.get(keyOf(owner, id));
  if (!was || was.version <= version)
    latest.set(keyOf(owner, id), { version, saved });
}

/** The draft id `s` is, or was created as (null: not created yet). */
export const idOf = (owner: string, s: Stored): string | null =>
  s.draftId ??
  (s.createKey ? createdAs.get(keyOf(owner, s.createKey)) : undefined) ??
  null;

/**
 * Draft `s` as this tab knows it now: its kept copy, the one source while the server lacks some
 * of it (the words, id, version and create key last written there); else, once everything is
 * saved and that copy has gone, the id it was created as and the version last saved, with what
 * that saved. Answers `s` itself when nothing newer is known.
 */
export function reconcile(owner: string, s: Stored): Stored {
  const id = idOf(owner, s);
  const kept = readStored(owner, id);
  // A story not created yet: only its own copy (the same create key), never another's.
  if (kept && (id !== null || (s.createKey && kept.createKey === s.createKey)))
    return { ...s, ...kept };
  if (!id) return s;
  const known = latest.get(keyOf(owner, id));
  if (!known || (s.draftId === id && (s.version ?? 0) >= known.version))
    return s;
  return {
    ...s,
    draftId: id,
    version: known.version,
    saved: known.saved,
    createKey: null,
    createSent: null,
  };
}
