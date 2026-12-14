import { newIdempotencyKey } from '@/lib/api-user';
import {
  holdOf,
  PREFIX,
  setShareItem,
  type ShareHold,
} from '@/lib/share-storage';
import { removeKept } from './draft-kept';
import {
  mergePatch,
  type SocialMediaSharing,
  type StoryFields,
  type StoryFormat,
} from './share-api';

/**
 * What the draft keeps in this tab's sessionStorage (use-draft.ts): its text until the server has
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
    const raw = window.sessionStorage.getItem(KNOWN_KEY(owner, draftId));
    return raw ? (JSON.parse(raw) as Known) : null;
  } catch {
    return null;
  }
}

/** Storage blocked, or its person forgotten since `hold`: the page goes on from what it holds. */
export function writeKnown(hold: ShareHold, draftId: string, known: Known) {
  setShareItem(hold, KNOWN_KEY(hold.owner, draftId), JSON.stringify(known));
}

/** The draft was sent: what this tab knew of it goes. */
export function forgetKnown(owner: string, draftId: string) {
  try {
    window.sessionStorage.removeItem(KNOWN_KEY(owner, draftId));
  } catch {
    // nothing to do
  }
}

/** The draft first created with `createKey`, if this tab knows it. */
export function createdWith(owner: string, createKey: string): string | null {
  const start = KNOWN_KEY(owner, '');
  try {
    const store = window.sessionStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(start)) continue;
      const known = JSON.parse(store.getItem(key) ?? 'null') as Known | null;
      if (known?.createKey === createKey) return key.slice(start.length);
    }
  } catch {
    // storage blocked or garbled: not known
  }
  return null;
}

/** Whether this device has something the server hasn't. */
export const dirty = (s: Stored) =>
  Object.keys(mergePatch(s.local, s.saved)).length > 0;

export function readStored(owner: string, id: string | null): Stored | null {
  try {
    const raw = window.sessionStorage.getItem(KEY(owner, id));
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null; // storage blocked or garbled: nothing to restore
  }
}

/**
 * Keeps `s` in this tab for `hold`'s person; false when storage refused (the words then live on
 * the page only) or that person was forgotten since `hold` was taken (signed out).
 */
export const writeStored = (hold: ShareHold, s: Stored): boolean =>
  setShareItem(hold, KEY(hold.owner, s.draftId), JSON.stringify(s));

/** Forgets the copy kept under `id`; false when storage refused (an older copy stays). */
export function removeStored(owner: string, id: string | null): boolean {
  try {
    window.sessionStorage.removeItem(KEY(owner, id));
    return true;
  } catch {
    return false;
  }
}

/** Forget the submission: it succeeded, or was definitely refused. Keep it when unknown. */
export function settleSubmit(owner: string, draftId: string) {
  try {
    window.sessionStorage.removeItem(SUBMIT_KEY(owner, draftId));
  } catch {
    // nothing to do
  }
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

/** The unresolved submission kept for this draft at `version`, if any (its body is fixed). */
export function keptSubmit(
  owner: string,
  draftId: string,
  version: number,
): SubmitAttempt | null {
  try {
    const kept = JSON.parse(
      window.sessionStorage.getItem(SUBMIT_KEY(owner, draftId)) ?? 'null',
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
  // Storage blocked: kept for this call only.
  setShareItem(
    holdOf(owner),
    SUBMIT_KEY(owner, draftId),
    JSON.stringify(attempt),
  );
  return attempt;
}
