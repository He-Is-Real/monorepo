import { ApiUserProblem, newIdempotencyKey } from '@/lib/api-user';
import {
  getShareItem,
  holdOf,
  PREFIX,
  removeShareItem,
  setShareItem,
  type ShareHold,
  shareKeysOf,
} from '@/lib/share-storage';
import { removeKept } from './draft-kept';
import {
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

export function readStored(owner: string, id: string | null): Stored | null {
  try {
    const raw = getShareItem(KEY(owner, id));
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null; // garbled: nothing to restore
  }
}

/** Keeps `s` in this tab for `hold`'s person, unless forgotten since it was taken (signed out). */
export const writeStored = (hold: ShareHold, s: Stored) =>
  setShareItem(hold, KEY(hold.owner, s.draftId), JSON.stringify(s));

/** Forgets the copy kept under `id`. */
export const removeStored = (owner: string, id: string | null) =>
  removeShareItem(KEY(owner, id));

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

/** A story's id, as api-user checks it: never a key of more than one part. */
const STORY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Our server says the story isn't there: deleted, here or elsewhere. */
export const isGone = (err: unknown) =>
  err instanceof ApiUserProblem && err.status === 404;

/**
 * The story was deleted (confirmed, or our server says it isn't there): everything this tab keeps
 * of it goes, with any copy of it as a story not created yet. Never another story's.
 */
export function forgetStory(owner: string, draftId: string) {
  // The id can come from the address (?draft=…): `new` is the story not created yet's own key.
  if (!STORY_ID.test(draftId) || draftId === 'new') return;
  const createKey = readKnown(owner, draftId)?.createKey;
  if (createKey && readStored(owner, null)?.createKey === createKey)
    removeStored(owner, null);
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
