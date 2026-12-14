import type { ShareHold } from '@/lib/share-storage';
import {
  createdWith,
  readKnown,
  type Stored,
  writeKnown,
} from './draft-storage';

/**
 * What this tab knows of each of a person's drafts, whichever part of it saved them: the share
 * page, the notice's Try again or a page's resend when back online (REQ-SAV-007). Next keeps a
 * page the person moved away from mounted but hidden (cacheComponents), so the share page can be
 * shown again holding a draft that a resend has created or saved since. Then it is `behind`, and
 * it opens the draft afresh (draft-catch-up.ts) rather than going on from what it held.
 *
 * A draft keeps one identity for its whole life in this tab: a story not created yet is known by
 * its create key (one per story, REQ-SAV-003), and once created by the id its create answered.
 * Kept in the tab's storage with the person's other keys, so it goes with them (signing out,
 * another person, a deleted account) and with the draft once submitted or sent; no words in it.
 */

/** The story first sent under `createKey` was created as draft `id`, at `version`. */
export function noteCreated(
  hold: ShareHold,
  createKey: string,
  id: string,
  version: number,
) {
  writeKnown(hold, id, { version, createKey });
}

/** Draft `id` is at `version` on our server (as this tab last saved it). */
export function noteSaved(hold: ShareHold, id: string, version: number) {
  const was = readKnown(hold.owner, id);
  if (!was || was.version <= version) writeKnown(hold, id, { ...was, version });
}

/** The draft id `s` is, or was created as (null: not created yet). */
export const idOf = (owner: string, s: Stored): string | null =>
  s.draftId ?? (s.createKey ? createdWith(owner, s.createKey) : null);

/**
 * Whether this tab has saved draft `s` since it was put on a page: created (the page still
 * holds it as not created yet) or saved at a newer version than the page holds.
 */
export function behind(owner: string, s: Stored): boolean {
  const id = idOf(owner, s);
  if (id !== s.draftId) return true;
  const known = id ? readKnown(owner, id) : null;
  return !!known && known.version > (s.version ?? 0);
}
