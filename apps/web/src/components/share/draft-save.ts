import type { MutableRefObject } from 'react';
import {
  ApiUserProblem,
  isSystemError,
  newIdempotencyKey,
  plainMessage,
  StaleVersion,
} from '@/lib/api-user';
import { newReference, referenceOf } from '@/lib/reference';
import { MAX_TRIES } from '@/lib/retries';
import { holdOf, type ShareHold, stillHeld } from '@/lib/share-storage';
import {
  dirty,
  forgetSubmitted,
  readKnown,
  readStored,
  removeStored,
  type Commit,
  type Stored,
  writeStored,
} from './draft-storage';
import {
  fieldsOf,
  mergePatch,
  type MyStory,
  normalise,
  type ShareApi,
  type StoryFields,
  type StoryFormat,
} from './share-api';
import { behind, idOf, noteCreated, noteSaved } from './draft-known';
import { agreementFor, noteChanged, noteRefused } from './draft-retry';
import { follow, leftBehind } from './draft-sends';
import { isCurrent, type OpenDraft, tokenOf } from './draft-token';
import type { Draft, SaveStatus, StaleOutcome } from './draft-types';

/**
 * One save of the draft (use-draft.ts): a create once it has what it needs, then the fields that
 * changed as a merge patch at its version, in at most the retries rule's three rounds. A `412`
 * gets the draft's one check (REQ-SAV-001, KC-24) and, only if nothing changed, one more try.
 */

/**
 * KC-24: whether the story as read now has exactly what this page last saved (title, text,
 * description, first name and themes, the themes in any order) and the picture it last knew.
 * A yes/no answer for the whole story, never field by field.
 */
export function unchangedSince(
  story: MyStory,
  saved: StoryFields,
  picture: string | null | undefined,
): boolean {
  const now = fieldsOf(story);
  const words = (f: StoryFields) =>
    JSON.stringify({
      ...normalise(f),
      themeIds: [...f.themeIds].sort(),
    });
  return (
    picture !== undefined &&
    words(now) === words(saved) &&
    (story.image?.path ?? null) === picture
  );
}

/** A written story needs its title and text; a video or audio story its title. */
export const canCreate = (f: StoryFields, format: StoryFormat = 'written') =>
  !!f.title.trim() && (format !== 'written' || !!f.body.trim());

/** What one save works on: the draft hook's state, latches and the check after a `412`. */
export interface SaveContext {
  api: ShareApi;
  owner: string;
  state: MutableRefObject<Stored>;
  /** False once the flow is gone: nothing more is asked or kept. */
  alive: MutableRefObject<boolean>;
  /** Latched when the story changed elsewhere: nothing is written until Reload. */
  conflict: MutableRefObject<boolean>;
  /** The draft hook's generation: it steps on when another draft (or a new story) is opened. */
  generation: MutableRefObject<number>;
  commit: Commit;
  setStatus: (status: SaveStatus) => void;
  /** Asks to reload (a second `412` in a row). */
  stop: () => void;
  whenStale: () => Promise<StaleOutcome>;
  /** Cancels this save's call under way, which then counts as no answer (REQ-SHR-169). */
  signal?: AbortSignal;
}

/** A draft no longer open: its copy on this device, kept only while the server lacks some of it. */
function keep(hold: ShareHold, s: Stored) {
  if (dirty(s)) writeStored(hold, s);
  else removeStored(hold.owner, s.draftId);
}

/**
 * A create refused for good: the next one sends the words as they are then. Its key stays (our
 * server keeps one only for a story made), unless it is `used`: a duplicate of this tab made its
 * story with it, from other words, so this copy's words are a story of their own.
 */
const withoutCreate = (s: Stored, used: boolean): Stored => {
  const createKey = used ? newIdempotencyKey() : s.createKey;
  if (used && createKey) ownKeys.add(createKey);
  return { ...s, createKey, createSent: null };
};
/** Keys given here in place of a used one: a story made with one is this tab's own. */
const ownKeys = new Set<string>();

const keyUsed = (err: unknown) =>
  err instanceof ApiUserProblem && err.code === 'idempotency_key_reused';

/** Something typed in a story not created yet. */
const begun = (f: StoryFields) => !!(f.title || f.body || f.description);

/** A story not created yet gets its one create key with its first words (REQ-SAV-003). */
export const withCreateKey = (s: Stored): Stored =>
  !s.draftId && !s.createKey && begun(s.local)
    ? { ...s, createKey: newIdempotencyKey() }
    : s;

/** A new draft created after another draft was opened: kept on this device under its id. */
function keepCreated(
  hold: ShareHold,
  s: Stored,
  created: { id: string; version: number },
  sent: StoryFields,
): Stored {
  const kept = readStored(hold.owner, null) ?? s;
  removeStored(hold.owner, null);
  const next: Stored = {
    ...kept,
    draftId: created.id,
    version: created.version,
    saved: sent,
    createKey: null,
    createSent: null,
    format: s.format,
    picture: null,
  };
  keep(hold, next);
  return next;
}

/** `s` as our server has `story`: its words, version and picture. */
export function asRead(s: Stored, story: MyStory): Stored {
  const server = fieldsOf(story);
  const picture = story.image?.path ?? null;
  return {
    ...s,
    local: server,
    saved: server,
    version: story.version,
    picture,
  };
}

/** Saves what's on this device; true when the server has it all. Throws a refusal to show. */
export async function saveDraft({
  api,
  owner,
  state,
  alive,
  conflict,
  generation,
  commit,
  setStatus,
  stop,
  whenStale,
  signal,
}: SaveContext): Promise<boolean> {
  // Another draft opened while this save waited for an answer: what the answer says belongs to
  // the draft this save started for, kept in its copy on this device, never to the one open.
  // Every write after an await asks `moved()` first (draft-token.ts; Codex #438 rounds 2 and 3).
  const open: OpenDraft = { owner, state, generation, alive };
  /**
   * Taken as this save starts: every write it makes carries it, so no answer writes anything for
   * someone signed out meanwhile (share-storage.ts), whichever path it takes.
   */
  const hold = holdOf(owner);
  const here = () => stillHeld(hold);
  /** The draft this save is for: no id yet for a new story, until its create answers. */
  const token = tokenOf(open);
  const moved = () => !isCurrent(open, token);
  /** A create refused for good (`withoutCreate`), for the open draft or its own copy. */
  const dropCreate = (createKey: string, used: boolean) => {
    if (!moved()) return commit(withoutCreate(state.current, used), hold);
    const kept = readStored(owner, null);
    if (kept?.createKey !== createKey) return;
    const next = withoutCreate(kept, used);
    writeStored(hold, next);
    // The share page out of sight goes on with the same key when it is shown again.
    if (stillOpen(null))
      state.current = {
        ...state.current,
        createKey: next.createKey,
        createSent: null,
      };
  };
  /** Whether what was sent of `s` is all there is: words typed since weren't refused. */
  const allSent = (s: Stored) => {
    const now = moved() ? readStored(owner, s.draftId) : state.current;
    return !now || !Object.keys(mergePatch(now.local, s.local)).length;
  };
  /**
   * The newest words of a story not created yet: words typed while its create was on its way (the
   * share page, while a page's resend made it) are in the copy kept under no id, so they stay to
   * save next, never lost.
   */
  const newest = () => (readStored(owner, null) ?? state.current).local;
  /**
   * The share page put out of sight meanwhile (Next keeps a page left in the background, its
   * effects stopped): `alive` is false, but this is still its draft. What a save answers then
   * goes on its copy on this device, for a page's resend to send the rest (leave-warning.ts), and
   * on the hidden page's own state, for when it is shown again.
   */
  const stillOpen = (draftId: string | null) =>
    generation.current === token.gen && state.current.draftId === draftId;
  /**
   * The share page out of sight holding draft `draftId`, with nothing of it kept on this device
   * (all saved, or its words changed back to what was saved): still this person's while this tab
   * still knows the draft (draft-known.ts; signing out forgets it). A save answered then goes on
   * the page's own state, so words it has that the server lacks are sent, never taken as saved.
   */
  const outOfSight = (draftId: string) =>
    stillOpen(draftId) && readKnown(owner, draftId) ? state.current : null;
  /** A create answered while the page was out of sight: its copy, with the newest words, moves. */
  const handOver = (
    createKey: string,
    created: { id: string; version: number },
    sent: StoryFields,
  ): false => {
    // Only while that copy is still this person's (never one forgotten for another person).
    if (readStored(owner, null)?.createKey !== createKey) return false;
    const next = keepCreated(hold, state.current, created, sent);
    if (stillOpen(null)) state.current = next;
    leftBehind(owner);
    return false;
  };
  /** A create answered: from now on the draft is known by its id, wherever it is. */
  const made = (
    s: Stored,
    createKey: string,
    created: { id: string; version: number },
    sent: StoryFields,
  ): boolean | 'next' => {
    if (!here()) return false;
    // Made: from now on this draft is known by its id, its save under way included.
    noteCreated(hold, createKey, created.id, created.version);
    follow(owner, null, created.id);
    // Gone meanwhile: its copy on this device moves to the story made. With no copy, a later
    // visit by this person replays the create (same key and body) and recovers the draft.
    if (!alive.current) return handOver(createKey, created, sent);
    if (moved() || state.current.draftId !== null) {
      keepCreated(hold, s, created, sent);
      return false;
    }
    token.id = created.id; // the same draft, now with its id
    const latest = newest();
    removeStored(owner, null);
    commit(
      {
        draftId: created.id,
        version: created.version,
        saved: sent,
        local: latest,
        createKey: null,
        createSent: null,
        format: s.format,
        picture: null, // a new story has none
      },
      hold,
    );
    return 'next';
  };
  /** The key made a duplicated tab's story: these words, none refused, go under their own at once. */
  const ownKey = (createKey: string): false | 'next' => {
    dropCreate(createKey, true);
    if (!moved()) return 'next';
    if (here()) leftBehind(owner);
    return false;
  };
  /**
   * The story just answered as made isn't there: a duplicate of this tab made it with the same key
   * and words, and it was deleted since. Our server answers a key it knows with what it made.
   * Asked once: a server that wrongly says "not found" can't have a draft made at every save.
   */
  const isGone = async (createKey: string, id: string): Promise<boolean> =>
    !ownKeys.has(createKey) &&
    api.story(id).then(
      () => false,
      (err: unknown) => err instanceof ApiUserProblem && err.status === 404,
    );
  /**
   * A new draft: created once it can be, with one key and exactly the body first sent under it.
   * Answers `next` once created (what changed since goes in the next round), else the result.
   */
  const create = async (s: Stored): Promise<boolean | 'next'> => {
    if (!canCreate(s.local, s.format)) {
      setStatus(begun(s.local) ? 'unsaved' : 'idle');
      return false;
    }
    // One create per key, with exactly the body first sent under it.
    const createKey = s.createKey ?? newIdempotencyKey();
    const sent =
      s.createKey && s.createSent ? s.createSent : normalise(s.local);
    commit({ ...s, createKey, createSent: sent }, hold);
    if (conflict.current) return false;
    setStatus('saving');
    let created;
    try {
      created = await api.create(
        sent,
        createKey,
        s.format ?? 'written',
        signal,
      );
    } catch (err) {
      // A definite refusal (e.g. the draft limit): the next try is a new create, with
      // whatever is on screen then. No answer, or a server error: keep both, to replay.
      if (err instanceof ApiUserProblem && err.status < 500) {
        if (keyUsed(err)) return ownKey(createKey);
        dropCreate(createKey, false);
        if (allSent(s)) noteRefused(hold, null, err);
      }
      // Thrown even when it isn't the page's to show: tried again if it may pass (draft-retry.ts).
      throw err;
    }
    if (await isGone(createKey, created.id)) return ownKey(createKey);
    return made(s, createKey, created, sent);
  };
  /**
   * A save of the draft refused: after a `412`, `again` when the one check said nothing changed
   * (REQ-SAV-001, KC-24), else false; a locked story submitted meanwhile is false too. Any other
   * refusal is thrown.
   */
  const refused = async (
    err: unknown,
    draftId: string,
    retried: boolean,
  ): Promise<false | 'again'> => {
    // Changed elsewhere: the one check (REQ-SAV-001, KC-24). Saving goes on only when nothing
    // this page wrote, chose or knew of the picture changed; never a merge.
    if (err instanceof StaleVersion) {
      // Refused again after the check said nothing changed: ask to reload.
      if (retried) {
        noteChanged(hold, draftId);
        stop();
        return false;
      }
      const outcome = await whenStale();
      // `same` only while this draft is open (the check answers `overtaken` otherwise).
      if (outcome === 'same' && !moved()) return 'again';
      // Not checked (`overtaken`): its next send makes the check.
      if (outcome === 'changed' || outcome === 'unreadable')
        noteChanged(hold, draftId);
      return false;
    }
    if (err instanceof ApiUserProblem && err.code === 'story_locked') {
      // Locked: it was submitted, e.g. by a submission whose answer was lost. If so,
      // there is nothing left to save here: say so (the flow shows "Thank you").
      // A read that fails says nothing of the save: it stays refused (REQ-ERR-038).
      const story = await api.story(draftId).catch(() => null);
      if (story && story.status !== 'editing') {
        if (here()) forgetSubmitted(owner, draftId); // its own copy, whichever draft is open
        if (!moved()) setStatus('submitted');
        return false;
      }
    }
    throw err;
  };
  /** A save answered: the draft's new version, and what the server now has. */
  const saved = (
    s: Stored,
    draftId: string,
    version: number,
    patch: Record<string, unknown>,
    sent: StoryFields,
  ): 'next' | false => {
    if (!here()) return false;
    // The share page left meanwhile: the answer still goes on this tab's copy, if it is still
    // there (never one forgotten for another person), so a later send starts from it.
    const gone = !alive.current;
    const mine = gone
      ? (readStored(owner, draftId) ?? outOfSight(draftId))
      : moved()
        ? (readStored(owner, draftId) ?? s)
        : state.current;
    if (!mine) return false;
    const has = { ...mine.saved };
    for (const k of Object.keys(patch) as (keyof StoryFields)[]) {
      (has as Record<string, unknown>)[k] = sent[k];
    }
    noteSaved(hold, draftId, version);
    if (gone || moved()) {
      keep(hold, { ...mine, draftId, version, saved: has });
      if (gone && stillOpen(draftId))
        state.current = { ...state.current, version, saved: has };
      if (gone) leftBehind(owner);
      return false;
    }
    commit({ ...state.current, version, saved: has }, hold);
    return 'next';
  };
  /** What changed since the last save, sent as a merge patch at the draft's version. */
  const save = async (
    s: Stored,
    draftId: string,
    retried: boolean,
  ): Promise<boolean | 'next' | 'again'> => {
    // A draft's title or text can't be empty: while the person is clearing one to rewrite
    // it, keep it on this device rather than send a save the server would refuse.
    if (!canCreate(s.local, s.format)) {
      setStatus('unsaved');
      return false;
    }
    const patch = mergePatch(s.local, s.saved);
    if (!Object.keys(patch).length) {
      setStatus('saved');
      return true;
    }
    if (conflict.current) return false;
    setStatus('saving');
    try {
      const sent = normalise(s.local);
      const { version } = await api.edit(
        draftId,
        s.version ?? 0,
        patch,
        signal,
      );
      return saved(s, draftId, version, patch, sent);
    } catch (err) {
      // A version refused is a refusal only once checked (`refused`).
      if (!(err instanceof StaleVersion) && allSent(s))
        noteRefused(hold, draftId, err);
      // As for a create: another page, or another draft, is open now.
      if (!alive.current || moved()) throw err;
      return refused(err, draftId, retried);
    }
  };
  /**
   * This tab created or saved the draft since the page took it (draft-known.ts), and the page
   * never got that: its read when shown again failed, or another one overtook it
   * (draft-catch-up.ts). The save goes on from the story as made, with the page's words: creating
   * it again would be answered with its first version, and saving on an old version refused, as if
   * changed elsewhere. A story really changed elsewhere since keeps the version this tab knew, so
   * the save is refused and asks to reload (REQ-SAV-001).
   */
  const goOnFromKnown = async (s: Stored): Promise<false | 'next'> => {
    const id = idOf(owner, s);
    const known = id === null ? null : readKnown(owner, id);
    if (id === null || !known) return false;
    setStatus('saving');
    const story = await api.story(id);
    if (!here() || moved()) return false;
    const now = state.current;
    if (now.draftId === null) {
      follow(owner, null, id);
      // Its copy as not created goes (words typed meanwhile put it back), never another story's.
      const copy = readStored(owner, null);
      if (copy && copy.createKey === s.createKey) removeStored(owner, null);
      token.id = id; // the same draft, now with its id
    }
    if (story.status !== 'editing') {
      forgetSubmitted(owner, id);
      // Known by its id, so a save already asked for finds it sent, and never creates it again.
      state.current = {
        ...now,
        draftId: id,
        version: story.version,
        createKey: null,
        createSent: null,
      };
      setStatus('submitted');
      return false;
    }
    const base = story.version === known.version ? asRead(now, story) : now;
    commit(
      {
        ...base,
        local: now.local,
        draftId: id,
        version: known.version,
        createKey: null,
        createSent: null,
        format: story.primaryFormat,
      },
      hold,
    );
    return 'next';
  };
  // A refused save gets one check and, if nothing changed, one more try: counted apart from
  // the rounds below, as for every other write of the story (KC-24).
  let retried = false;
  // A create, the save of what changed since, then "saved": the retries rule's three rounds.
  for (let round = 0; round < MAX_TRIES; round++) {
    if (!alive.current || conflict.current || moved()) return false;
    const s = state.current;
    const step = behind(owner, s)
      ? await goOnFromKnown(s)
      : s.draftId
        ? await save(s, s.draftId, retried)
        : await create(s);
    if (step === 'again') {
      retried = true;
      round--; // the try again doesn't use up a round
      continue;
    }
    if (step !== 'next') return step;
  }
  return !moved() && !dirty(state.current);
}

/** What a read of the story that failed shows: its message and reference (REQ-ERR-016). */
export const readFailure = (err: unknown) => ({
  message: plainMessage(
    err,
    'The latest version couldn’t be loaded. Please try again.',
  ),
  reference: isSystemError(err) ? (referenceOf(err) ?? newReference()) : null,
});

const NOT_SAVED = 'Your story couldn’t be saved. Please try again.';

/** What a refused save shows when it isn't sent again (`err`: its error, if this page knows it). */
export const refusedMessage = (err: unknown): string =>
  err ? saveFailure(err).message : NOT_SAVED;

/**
 * What a failed save shows: the agreement it waits for (plan 4e), the reference of a failure on
 * our side (the call's, or a fresh one), and its message.
 */
export function saveFailure(err: unknown): {
  needs: Draft['agreementNeeded'];
  reference: string | null;
  message: string;
} {
  const needs = agreementFor(err);
  return {
    needs,
    reference:
      !needs && isSystemError(err)
        ? (referenceOf(err) ?? newReference())
        : null,
    message: needs
      ? 'Please agree to the latest version to save your story.'
      : plainMessage(err, NOT_SAVED),
  };
}
