import {
  createdWith,
  dirty,
  readKnown,
  readStored,
  removeStored,
  type Stored,
  writeKnown,
  writeStored,
} from './draft-storage';

/**
 * What this tab knows of each of a person's drafts, whichever part of it saved them: the share
 * page, the notice's Try again or a page's resend when back online (REQ-SAV-007). Next keeps a
 * page the person moved away from mounted but hidden (cacheComponents), so the share page can be
 * shown again with what it held before it was hidden, or hold a story not created yet that a
 * resend has just created. Before each save and when shown again it takes from this tab what it
 * is (id, version, what the server has, create key; `reconcile`), never from what it held then
 * (REQ-SAV-001). The words are the page's own: the newest typed in this tab (REQ-SHR-034).
 *
 * A draft keeps one identity for its whole life in this tab: a story not created yet is known by
 * its create key (one per story, REQ-SAV-003), and once created by the id its create answered.
 * Kept in the tab's storage with the person's other keys, so it goes with them (signing out,
 * another person, a deleted account) and with the draft once submitted; no words in it.
 */

/** The story first sent under `createKey` was created as draft `id`, at `version`. */
export function noteCreated(
  owner: string,
  createKey: string,
  id: string,
  version: number,
) {
  writeKnown(owner, id, { version, createKey });
}

/** Draft `id` is at `version` on our server (as this tab last saved it). */
export function noteSaved(owner: string, id: string, version: number) {
  const was = readKnown(owner, id);
  if (!was || was.version <= version)
    writeKnown(owner, id, { ...was, version });
}

/** The draft id `s` is, or was created as (null: not created yet). */
const idOf = (owner: string, s: Stored): string | null =>
  s.draftId ?? (s.createKey ? createdWith(owner, s.createKey) : null);

const sameDraft = (a: Stored, b: Stored) =>
  a.draftId === b.draftId &&
  a.version === b.version &&
  a.createKey === b.createKey &&
  JSON.stringify([a.saved, a.createSent]) ===
    JSON.stringify([b.saved, b.createSent]);

/** What this tab knows `s` to be: from its kept copy, else its id and last version. */
function known(owner: string, s: Stored): Stored {
  const id = idOf(owner, s);
  const kept = readStored(owner, id);
  // A story not created yet: only its own copy (the same create key), never another's.
  if (kept && (id !== null || (s.createKey && kept.createKey === s.createKey)))
    return {
      ...s,
      draftId: kept.draftId,
      version: kept.version,
      saved: kept.saved,
      createKey: kept.createKey,
      createSent: kept.createSent,
    };
  const last = id ? readKnown(owner, id) : null;
  if (!id || !last || (s.draftId === id && (s.version ?? 0) >= last.version))
    return s;
  // Everything saved, its copy gone: the page writes its words to that copy as they change,
  // and the copy goes only once the server has them all, so the server has the page's words.
  // Unless the page, holding it as not created yet, wrote newer words under no id: then what the
  // server has isn't known here, and the next save sends every field as on the page.
  const typedSince =
    s.draftId === null && readStored(owner, null)?.createKey === s.createKey;
  return {
    ...s,
    draftId: id,
    version: last.version,
    saved: typedSince ? s.saved : s.local,
    createKey: null,
    createSent: null,
  };
}

/**
 * Draft `s` as this tab knows it now, with the page's own words. A story the page held as not
 * created yet that has been created moves to its id: the copy kept under no id goes, and its
 * copy under the id has the page's words. Answers `s` itself when nothing changed.
 */
export function reconcile(owner: string, s: Stored): Stored {
  const now = known(owner, s);
  if (sameDraft(now, s)) return s;
  if (s.draftId === null && now.draftId !== null) {
    if (readStored(owner, null)?.createKey === s.createKey)
      removeStored(owner, null);
  }
  if (now.draftId !== null) {
    if (dirty(now)) writeStored(owner, now);
    else removeStored(owner, now.draftId);
  }
  return now;
}
