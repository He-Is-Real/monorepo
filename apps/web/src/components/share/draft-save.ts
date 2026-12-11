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
import {
  dirty,
  forgetSubmitted,
  readStored,
  removeStored,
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
import type { Draft, SaveStatus, StaleOutcome } from './use-draft';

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
  commit: (next: Stored) => void;
  setStatus: (status: SaveStatus) => void;
  /** Asks to reload (a second `412` in a row). */
  stop: () => void;
  whenStale: () => Promise<StaleOutcome>;
}

/** A draft no longer open: its copy on this device, kept only while the server lacks some of it. */
function keep(owner: string, s: Stored) {
  if (dirty(s)) writeStored(owner, s);
  else removeStored(owner, s.draftId);
}

/** Something typed in a story not created yet. */
const begun = (f: StoryFields) => !!(f.title || f.body || f.description);

/** A new draft created after another draft was opened: kept on this device under its id. */
function keepCreated(
  owner: string,
  s: Stored,
  created: { id: string; version: number },
  sent: StoryFields,
): false {
  const kept = readStored(owner, null) ?? s;
  removeStored(owner, null);
  keep(owner, {
    ...kept,
    draftId: created.id,
    version: created.version,
    saved: sent,
    createKey: null,
    createSent: null,
    format: s.format,
    picture: null,
  });
  return false;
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
}: SaveContext): Promise<boolean> {
  // Another draft opened while this save waited for its answer: what the answer says belongs
  // to the draft this save started on, kept in its copy on this device, never to the one open.
  // Both the generation and the draft's id must still be this save's (Codex #438 round 2).
  const gen = generation.current;
  /** The draft this save is for: none yet for a new story, until its create answers. */
  let own = state.current.draftId;
  const moved = () =>
    generation.current !== gen ||
    (own !== null && state.current.draftId !== own);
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
    commit({ ...s, createKey, createSent: sent });
    if (conflict.current) return false;
    setStatus('saving');
    let created;
    try {
      created = await api.create(sent, createKey, s.format ?? 'written');
    } catch (err) {
      if (!alive.current) return false;
      // A definite refusal (e.g. the draft limit): the next try is a new create, with
      // whatever is on screen then. No answer, or a server error: keep both, to replay.
      if (err instanceof ApiUserProblem && err.status < 500) {
        commit({ ...state.current, createKey: null, createSent: null });
      }
      throw err;
    }
    // Gone meanwhile: the copy on this device (with the key and body) stays, so a later
    // visit by this person replays the create and recovers the draft.
    if (!alive.current) return false;
    if (moved() || state.current.draftId !== null)
      return keepCreated(owner, s, created, sent);
    own = created.id;
    removeStored(owner, null);
    commit({
      draftId: created.id,
      version: created.version,
      saved: sent,
      local: state.current.local,
      createKey: null,
      createSent: null,
      format: s.format,
      picture: null, // a new story has none
    });
    return 'next';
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
        stop();
        return false;
      }
      const outcome = await whenStale();
      return alive.current && outcome === 'same' ? 'again' : false;
    }
    if (err instanceof ApiUserProblem && err.code === 'story_locked') {
      // Locked: it was submitted, e.g. by a submission whose answer was lost. If so,
      // there is nothing left to save here: say so (the flow shows "Thank you").
      const story = await api.story(draftId);
      if (!alive.current) return false;
      if (story.status !== 'editing') {
        forgetSubmitted(owner, draftId);
        setStatus('submitted');
        return false;
      }
    }
    throw err;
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
      const { version } = await api.edit(draftId, s.version ?? 0, patch);
      if (!alive.current) return false;
      const mine = moved() ? (readStored(owner, draftId) ?? s) : state.current;
      const saved = { ...mine.saved };
      for (const k of Object.keys(patch) as (keyof StoryFields)[]) {
        (saved as Record<string, unknown>)[k] = sent[k];
      }
      if (moved()) {
        keep(owner, { ...mine, draftId, version, saved });
        return false;
      }
      commit({ ...state.current, version, saved });
      return 'next';
    } catch (err) {
      if (!alive.current || moved()) return false;
      return refused(err, draftId, retried);
    }
  };
  // A refused save gets one check and, if nothing changed, one more try: counted apart from
  // the rounds below, as for every other write of the story (KC-24).
  let retried = false;
  // A create, the save of what changed since, then "saved": the retries rule's three rounds.
  for (let round = 0; round < MAX_TRIES; round++) {
    if (!alive.current || conflict.current || moved()) return false;
    const s = state.current;
    const step = s.draftId
      ? await save(s, s.draftId, retried)
      : await create(s);
    if (step === 'again') {
      retried = true;
      round--; // the try again doesn't use up a round
      continue;
    }
    if (step !== 'next') return step;
  }
  return !dirty(state.current);
}

/**
 * What a failed save shows: the agreement it waits for (plan 4e), the reference of a failure on
 * our side (the call's, or a fresh one), and its message.
 */
export function saveFailure(err: unknown): {
  needs: Draft['agreementNeeded'];
  reference: string | null;
  message: string;
} {
  const needs =
    err instanceof ApiUserProblem
      ? err.code === 'testimony_consent_required'
        ? 'testimony-consent'
        : err.code === 'terms_agreement_required'
          ? 'terms-of-use'
          : null
      : null;
  return {
    needs,
    reference:
      !needs && isSystemError(err)
        ? (referenceOf(err) ?? newReference())
        : null,
    message: needs
      ? 'Your story is kept on this device. Please agree to the latest version to save it.'
      : plainMessage(
          err,
          'Your story couldn’t be saved. It’s kept on this device; try again.',
          'Your story is kept on this device.',
        ),
  };
}
