import { newIdempotencyKey } from '@/lib/api-user';
import {
  getShareItem,
  holdOf,
  PREFIX,
  removeShareItem,
  setShareItem,
  type ShareHold,
  shareKeysOf,
} from '@/lib/share-storage';
import type { AgreementName } from '@/lib/legal-text';
import { removeKept } from './draft-kept';
import {
  EMPTY_FIELDS,
  mergePatch,
  type SocialMediaSharing,
  type StoryFields,
  type StoryFormat,
} from './share-api';

/**
 * What the draft keeps in this tab (use-draft.ts, share-storage.ts): its text until the server has
 * it, and a submission until its answer settles it.
 *
 * Keys are per signed-in person (their Clerk user id), so text one person left in a shared tab
 * is never shown to, or saved as, the next person who signs in there; starting the flow also
 * deletes anyone else's (forgetShareStorageExcept).
 */

export interface Stored {
  draftId: string | null;
  version: number | null;
  saved: StoryFields;
  local: StoryFields;
  /**
   * The key its create is sent with: given with its first words (use-draft.ts), so each copy of a
   * tab duplicated before the first save sends the same one (REQ-SAV-003).
   */
  createKey: string | null;
  /**
   * What the create with `createKey` sent, exactly. If its answer is lost, the retry sends the
   * same key and the same body, so api-user replays it and the draft's id is recovered;
   * what changed since then goes in a PATCH afterwards. Cleared once it's answered.
   */
  createSent: StoryFields | null;
  /** The story's format (video and audio, M2 plan PR 7); missing = written (older tabs). */
  format?: StoryFormat;
  /**
   * The path of the picture this page last knew the story to have (null: none; missing: not
   * known, as in older tabs). Part of the check after a refused write (REQ-SAV-001, KC-24).
   */
  picture?: string | null;
}

/** A new story, before its first words. */
export const NOTHING_TYPED: Stored = {
  draftId: null,
  version: null,
  saved: EMPTY_FIELDS,
  local: EMPTY_FIELDS,
  createKey: null,
  createSent: null,
};

/**
 * Puts `next` on the page and keeps it on this device, under `hold` (share-storage.ts): taken
 * when the read, save or create that answered with `next` started, or now for typing.
 */
export type Commit = (next: Stored, hold: ShareHold) => void;

/**
 * A submission being tried: its Idempotency-Key, the story version it was sent at and its body
 * (plan 4e: the social media sharing consent's version, if ticked), all sent again as they were.
 */
export interface SubmitAttempt {
  key: string;
  draftId: string;
  version: number;
  share?: SocialMediaSharing;
}

const KEY = (owner: string, id: string | null) =>
  `${PREFIX}${owner}:${id ?? 'new'}`;
const SUBMIT_KEY = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:submit:${draftId}`;
const REFUSED_KEY = (owner: string, id: string | null) =>
  `${PREFIX}${owner}:refused:${id ?? 'new'}`;
const KNOWN_KEY = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:known:${draftId}`;

/**
 * What this tab last knew of a draft on our server (draft-known.ts): its version, and the key
 * its create was sent with. No words: those are only in the draft's own copy, while unsaved.
 */
export interface Known {
  version: number;
  createKey?: string;
}

export function readKnown(owner: string, draftId: string): Known | null {
  try {
    const raw = getShareItem(KNOWN_KEY(owner, draftId));
    return raw ? (JSON.parse(raw) as Known) : null;
  } catch {
    return null;
  }
}

export function writeKnown(hold: ShareHold, draftId: string, known: Known) {
  setShareItem(hold, KNOWN_KEY(hold.owner, draftId), JSON.stringify(known));
}

/** The draft was sent: what this tab knew of it goes. */
export function forgetKnown(owner: string, draftId: string) {
  removeShareItem(KNOWN_KEY(owner, draftId));
}

/** The draft first created with `createKey`, if this tab knows it. */
export function createdWith(owner: string, createKey: string): string | null {
  const start = KNOWN_KEY(owner, '');
  try {
    for (const key of shareKeysOf(owner)) {
      if (!key.startsWith(start)) continue;
      const known = JSON.parse(getShareItem(key) ?? 'null') as Known | null;
      if (known?.createKey === createKey) return key.slice(start.length);
    }
  } catch {
    // garbled: not known
  }
  return null;
}

/** Whether this device has something the server hasn't. */
export const dirty = (s: Stored) =>
  Object.keys(mergePatch(s.local, s.saved)).length > 0;

/**
 * A story had a description beside its body until BWF1, and a tab may still keep words from then:
 * they move into an empty body, as data/0011 moved them in the database.
 */
function oneText({
  description,
  ...f
}: StoryFields & { description?: string }): StoryFields {
  return { ...f, body: f.body.trim() ? f.body : (description ?? f.body) };
}

export function readStored(owner: string, id: string | null): Stored | null {
  try {
    const raw = getShareItem(KEY(owner, id));
    if (!raw) return null;
    const s = JSON.parse(raw) as Stored;
    return {
      ...s,
      saved: oneText(s.saved),
      local: oneText(s.local),
      createSent: s.createSent && oneText(s.createSent),
    };
  } catch {
    return null; // garbled: nothing to restore
  }
}

/**
 * The copy of the story not created yet that `createKey` makes; null when the tab keeps another
 * story there, or none.
 */
export function readNew(
  owner: string,
  createKey: string | null,
): Stored | null {
  const s = readStored(owner, null);
  return s?.createKey === createKey ? s : null;
}

/** Forgets that copy, never another story's. */
export function removeNew(owner: string, createKey: string | null) {
  if (readNew(owner, createKey)) removeStored(owner, null);
}

/** Keeps `s` in this tab for `hold`'s person, unless forgotten since it was taken (signed out). */
export const writeStored = (hold: ShareHold, s: Stored) =>
  setShareItem(hold, KEY(hold.owner, s.draftId), JSON.stringify(s));

/** Forgets the copy kept under `id`, with any refusal of its save. */
export function removeStored(owner: string, id: string | null) {
  removeShareItem(KEY(owner, id));
  removeShareItem(REFUSED_KEY(owner, id));
}

/**
 * Why our server refused draft `id`'s last save, kept until the person acts (draft-retry.ts): the
 * agreement it waits for, the story changed elsewhere, or any other refusal of what they wrote. No
 * words in it.
 */
export type Refusal = AgreementName | 'changed' | 'other';

export function readRefusal(owner: string, id: string | null): Refusal | null {
  try {
    const raw = getShareItem(REFUSED_KEY(owner, id));
    return raw ? (JSON.parse(raw) as Refusal) : null;
  } catch {
    return null; // garbled: none known
  }
}

/** Keeps the refusal in this tab, so a page loaded in full knows it too. */
export const writeRefusal = (
  hold: ShareHold,
  id: string | null,
  why: Refusal,
) => setShareItem(hold, REFUSED_KEY(hold.owner, id), JSON.stringify(why));

export const removeRefusal = (owner: string, id: string | null) =>
  removeShareItem(REFUSED_KEY(owner, id));

/** The drafts whose refused save waits for `agreement` (null: a story not created yet). */
export function waitingFor(
  owner: string,
  agreement: AgreementName,
): (string | null)[] {
  const start = REFUSED_KEY(owner, '');
  return shareKeysOf(owner)
    .filter((key) => key.startsWith(start))
    .map((key) => key.slice(start.length))
    .map((id) => (id === 'new' ? null : id))
    .filter((id) => readRefusal(owner, id) === agreement);
}

/** Forget the submission: it succeeded, or was definitely refused. Keep it when unknown. */
export function settleSubmit(owner: string, draftId: string) {
  removeShareItem(SUBMIT_KEY(owner, draftId));
}

/**
 * The draft was submitted (here or elsewhere): nothing of it is kept on this device, its
 * "Your unsaved changes" included (REQ-SAV-006).
 */
export function forgetSubmitted(owner: string, draftId: string) {
  removeStored(owner, draftId);
  forgetKnown(owner, draftId);
  removeKept(owner, draftId);
  settleSubmit(owner, draftId);
}

/**
 * Our server confirmed this tab's own request to delete the story: everything the tab keeps of it
 * goes, with any copy of it as a story not created yet. Never another story's. Never for a 404: a
 * fault on our side answers one too, for a story that is still there (REQ-SAV-008).
 */
export function forgetStory(owner: string, draftId: string) {
  const createKey = readKnown(owner, draftId)?.createKey;
  if (createKey) removeNew(owner, createKey);
  for (const key of shareKeysOf(owner))
    if (key.endsWith(`:${draftId}`)) removeShareItem(key);
}

/** The unresolved submission kept for this draft at `version`, if any (its body is fixed). */
export function keptSubmit(
  owner: string,
  draftId: string,
  version: number,
): SubmitAttempt | null {
  try {
    const kept = JSON.parse(
      getShareItem(SUBMIT_KEY(owner, draftId)) ?? 'null',
    ) as SubmitAttempt | null;
    // The same draft at the same version: the same submission. A changed draft means the
    // earlier one can't have gone through (a submitted story can't be saved).
    return kept &&
      kept.draftId === draftId &&
      kept.version === version &&
      (kept.share === undefined || Number.isInteger(kept.share.version))
      ? kept
      : null;
  } catch {
    return null; // unreadable: none
  }
}

/**
 * The submission to send for this draft at `version`: the unresolved one when there is one for
 * that version, else a new one, kept until it's settled.
 */
export function beginSubmit(
  owner: string,
  draftId: string,
  version: number,
  share?: SocialMediaSharing,
): SubmitAttempt {
  // A submission whose outcome is unknown is sent again exactly as it was.
  const kept = keptSubmit(owner, draftId, version);
  if (kept) return kept;
  const attempt: SubmitAttempt = {
    key: newIdempotencyKey(),
    draftId,
    version,
    ...(share ? { share } : {}),
  };
  setShareItem(
    holdOf(owner),
    SUBMIT_KEY(owner, draftId),
    JSON.stringify(attempt),
  );
  return attempt;
}
