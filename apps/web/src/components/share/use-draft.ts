'use client';

import { newReference, referenceOf } from '@/lib/reference';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiUserProblem,
  ApiUserUnavailable,
  isNoAnswer,
  isSystemError,
  newIdempotencyKey,
  plainMessage,
  StaleVersion,
} from '@/lib/api-user';
import { MAX_TRIES } from '@/lib/retries';
import { forgetShareStorageExcept, PREFIX } from '@/lib/share-storage';
import {
  EMPTY_FIELDS,
  fieldsOf,
  mergePatch,
  type MyStory,
  normalise,
  type ShareApi,
  type SocialMediaSharing,
  type StoryFields,
  type StoryFormat,
} from './share-api';

/**
 * A written draft and its autosave (concern C8):
 *
 * - Every change is kept in this tab's sessionStorage at once, and stays there until the server
 *   has it: a reload, a crash or api-user being down never loses what the person wrote.
 * - The draft is created (`POST /v1/stories`, one Idempotency-Key kept across retries) once it
 *   has a title and some text: nothing is stored on the server before that.
 * - Then each pause in typing sends the changed fields as a merge patch with `If-Match`.
 * - A `412` (another tab, or a background write) stops autosaving and asks the person to reload,
 *   as the staff pages do (REQ-SAV-001, D70; Joel 2026-11-29): nothing is merged or
 *   overwritten. The text on screen stays until they press Reload, which puts the server's
 *   latest version on the page and drops this page's unsaved changes.
 */

export type SaveStatus =
  | 'idle' // nothing typed yet
  | 'unsaved' // kept on this device; no draft on the server yet (needs a title and text)
  | 'saving'
  | 'saved'
  | 'offline' // api-user couldn't be reached, or its answer couldn't be read; kept on this device
  | 'conflict' // the story changed elsewhere: the save was refused; the person reloads
  | 'error' // refused (e.g. the weekly limit); `error` says why
  | 'submitted'; // it has been submitted meanwhile (e.g. a submission whose answer was lost)

interface Stored {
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

/** What a write refused as changed elsewhere (`412`) found when the story was read again. */
export type StaleOutcome =
  /** Only something else moved the version on: adopted; the write may go again, once. */
  | 'same'
  /** Its words, themes or picture changed elsewhere: the page asks to reload. */
  | 'changed'
  /** Submitted meanwhile: nothing left to save here. */
  | 'submitted'
  /** The read failed: still asked to reload (Reload reads it again). */
  | 'unreadable';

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

export interface Draft {
  draftId: string | null;
  /**
   * Steps on only when another draft is opened (`load` with another id), never when this draft's
   * first save gives it its id: work waiting on this draft can tell the two apart (Codex #212
   * round 2).
   */
  generation: number;
  version: number | null;
  /** Written, video or audio: chosen at the start, or the loaded draft's. */
  format: StoryFormat;
  /** The format of a draft not created yet (Choose). */
  setFormat: (format: StoryFormat) => void;
  fields: StoryFields;
  status: SaveStatus;
  /**
   * The loaded story went for review before (sent back for changes, or taken down with Edit):
   * sending it again doesn't count against the weekly limit.
   */
  submittedBefore: boolean;
  error: string | null;
  /**
   * The reference of the save that failed on our side (no answer, or "try again later"): the
   * call's, or a fresh one; for the reference line under the message. Null otherwise.
   */
  errorReference: string | null;
  /** The last save got no answer at all ("We couldn't reach He Is Real…"). */
  noAnswer: boolean;
  /**
   * Counts the saves refused because a chosen theme no longer exists (themes plan v3): the
   * choice is cleared and the flow reads the themes again.
   */
  themesChanged: number;
  /**
   * A save was refused until the person agrees (plan 4e: `testimony_consent_required` or
   * `terms_agreement_required`); the flow asks, and the draft stays on this device meanwhile.
   */
  agreementNeeded: 'testimony-consent' | 'terms-of-use' | null;
  update: (change: Partial<StoryFields>) => void;
  /** Saves now; true when the server has everything on screen. */
  flush: () => Promise<boolean>;
  /**
   * Loads a draft from the server (resuming after a reload, or "Continue"). Answers whether it
   * can still be edited: `false` when it has been submitted meanwhile (e.g. a submission whose
   * answer was lost went through), and then nothing is kept for it.
   */
  load: (id: string) => Promise<boolean>;
  /**
   * After a conflict: reads the story again and puts the server's version on the page, dropping
   * this page's unsaved changes. If it can't be read, the conflict stays and `error` says why.
   */
  reload: () => Promise<void>;
  /** Steps on each Reload, so what the page read of the story elsewhere (its picture) is read again. */
  reloads: number;
  /**
   * True from the moment a save is refused as changed elsewhere until Reload: nothing may be
   * written to the story meanwhile (autosave, or a panel's own change such as removing a picture).
   */
  conflicted: () => boolean;
  /**
   * Another write to the story (an upload request, removing a picture) was refused as changed
   * elsewhere (412): the same as a refused save. Nothing more is written until Reload.
   */
  changedElsewhere: () => void;
  /**
   * The one check every write of the story makes after a `412` (REQ-SAV-001, KC-24): it stops
   * every save, reads the story once, and answers `same` (version adopted, saving resumes; the
   * caller may send its write again, once) or otherwise leaves the page asking to reload.
   */
  whenStale: () => Promise<StaleOutcome>;
  /** The picture this page put on or took off, or read as the story's (its path; null: none). */
  knowPicture: (path: string | null) => void;
  /** After submitting: forget the copy on this device. */
  forget: () => void;
  /** The story's new version after a command (submit) moved it. */
  setVersion: (version: number) => void;
  /** The draft's id and version now (after a save), not as of the last render. */
  current: () => { draftId: string | null; version: number | null };
  /**
   * The submission to send for this draft at `version`: the unresolved one when there is
   * one for that version, else a new one, kept (in this tab's storage, per person and draft)
   * until it's settled. So a lost answer, then Back and Review again, or a reload, sends the
   * same key and the API replays what happened (Codex #118).
   */
  beginSubmit: (
    draftId: string,
    version: number,
    share?: SocialMediaSharing,
  ) => SubmitAttempt;
  /** The unresolved submission kept for this draft at `version`, if any (its body is fixed). */
  keptSubmit: (draftId: string, version: number) => SubmitAttempt | null;
  /** Forget the submission: it succeeded, or was definitely refused. Keep it when unknown. */
  settleSubmit: (draftId: string) => void;
}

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

/**
 * Keys are per signed-in person (their Clerk user id), so text one person left in a shared tab
 * is never shown to, or saved as, the next person who signs in there; starting the flow also
 * deletes anyone else's (forgetShareStorageExcept).
 */
const KEY = (owner: string, id: string | null) =>
  `${PREFIX}${owner}:${id ?? 'new'}`;
const SUBMIT_KEY = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:submit:${draftId}`;

const DEBOUNCE_MS = 1200;

function readStored(owner: string, id: string | null): Stored | null {
  try {
    const raw = window.sessionStorage.getItem(KEY(owner, id));
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null; // storage blocked or garbled: nothing to restore
  }
}

function writeStored(owner: string, s: Stored) {
  try {
    window.sessionStorage.setItem(KEY(owner, s.draftId), JSON.stringify(s));
  } catch {
    // Storage blocked: the text still lives on screen and goes to the server.
  }
}

function removeStored(owner: string, id: string | null) {
  try {
    window.sessionStorage.removeItem(KEY(owner, id));
  } catch {
    // nothing to do
  }
}

const dirty = (s: Stored) =>
  Object.keys(mergePatch(s.local, s.saved)).length > 0;
/** A written story needs its title and text; a video or audio story its title. */
export const canCreate = (f: StoryFields, format: StoryFormat = 'written') =>
  !!f.title.trim() && (format !== 'written' || !!f.body.trim());

/** `owner`: the signed-in person's Clerk user id. */
export function useDraft(api: ShareApi | null, owner: string): Draft {
  const state = useRef<Stored>({
    draftId: null,
    version: null,
    saved: EMPTY_FIELDS,
    local: EMPTY_FIELDS,
    createKey: null,
    createSent: null,
  });
  const [, render] = useState(0);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [errorReference, setErrorReference] = useState<string | null>(null);
  const [noAnswer, setNoAnswer] = useState(false);
  const [themesChanged, setThemesChanged] = useState(0);
  const [agreementNeeded, setAgreementNeeded] =
    useState<Draft['agreementNeeded']>(null);
  /**
   * Latched at once (not on the next render) when a save is refused as changed elsewhere: every
   * write checks it, so a save already queued or running stops before its next request.
   */
  const conflict = useRef(false);
  const [submittedBefore, setSubmittedBefore] = useState(false);
  const [reloads, setReloads] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = useRef<Promise<boolean> | null>(null);
  const again = useRef(false);
  /**
   * False once this flow is gone (the page left, or another person signed in: the flow is keyed
   * by its owner). A save still on its way then stops where it is: no further request, and
   * nothing written to this tab's storage for a person who has left (Codex #118 round 4).
   */
  const alive = useRef(true);
  const generation = useRef(0);

  const commit = useCallback(
    (next: Stored) => {
      state.current = next;
      if (dirty(next) || !next.draftId) writeStored(owner, next);
      else removeStored(owner, next.draftId); // the server has it all
      render((n) => n + 1);
    },
    [owner],
  );

  /** Changed elsewhere (REQ-SAV-001): stop every save until the person reloads. */
  const stop = useCallback(() => {
    conflict.current = true;
    again.current = false;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setStatus('conflict');
  }, []);

  /** The check after a 412 under way, shared by every write that was refused meanwhile. */
  const checking = useRef<Promise<StaleOutcome> | null>(null);
  /** The last check's read failed: the next check reads again (the latch stays meanwhile). */
  const unread = useRef(false);
  const whenStale = useCallback((): Promise<StaleOutcome> => {
    if (checking.current) return checking.current;
    const id = state.current.draftId;
    // Already asked to reload: only Reload ends that (or a read that failed, tried again).
    if (!api || !id || (conflict.current && !unread.current)) {
      if (!conflict.current) stop();
      return Promise.resolve('changed');
    }
    // Latched before the read, so no other write goes while it's under way, or if it fails.
    conflict.current = true;
    again.current = false;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const run = (async (): Promise<StaleOutcome> => {
      let story: MyStory;
      try {
        story = await api.story(id);
      } catch (err) {
        if (alive.current) {
          unread.current = true;
          // Still asked to reload, with why the story couldn't be read.
          setError(
            plainMessage(
              err,
              'The latest version couldn’t be loaded. Please try again.',
            ),
          );
          setErrorReference(
            isSystemError(err) ? (referenceOf(err) ?? newReference()) : null,
          );
          setNoAnswer(isNoAnswer(err));
          setStatus('conflict');
        }
        return 'unreadable';
      }
      if (!alive.current) return 'unreadable';
      unread.current = false;
      setError(null);
      setErrorReference(null);
      setNoAnswer(false);
      if (story.status !== 'editing') {
        removeStored(owner, id);
        try {
          window.sessionStorage.removeItem(SUBMIT_KEY(owner, id));
        } catch {
          // nothing to do
        }
        setStatus('submitted');
        return 'submitted';
      }
      const s = state.current;
      if (s.draftId === id && unchangedSince(story, s.saved, s.picture)) {
        // Only something else moved it on (e.g. a video finishing processing): carry on.
        conflict.current = false;
        commit({ ...s, version: story.version });
        return 'same';
      }
      setStatus('conflict');
      return 'changed';
    })();
    checking.current = run;
    void run.finally(() => {
      if (checking.current === run) checking.current = null;
    });
    return run;
  }, [api, commit, owner, stop]);

  // A new draft's text from before a reload, in this tab.
  useEffect(() => {
    forgetShareStorageExcept(owner);
    const stored = readStored(owner, null);
    if (stored && !state.current.draftId) {
      commit(stored);
      setStatus(canCreate(stored.local, stored.format) ? 'unsaved' : 'idle');
    }
  }, [commit, owner]);

  const saveOnce = useCallback(async (): Promise<boolean> => {
    if (!api) return false;
    // A refused save gets one check and, if nothing changed, one more try: counted apart from
    // the rounds below, as for every other write of the story (KC-24).
    let retried = false;
    // A create, the save of what changed since, then "saved": the retries rule's three rounds.
    for (let round = 0; round < MAX_TRIES; round++) {
      if (!alive.current || conflict.current) return false;
      const s = state.current;
      if (!s.draftId) {
        if (!canCreate(s.local, s.format)) {
          setStatus(
            s.local.title || s.local.body || s.local.description
              ? 'unsaved'
              : 'idle',
          );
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
        continue;
      }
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
        const { version } = await api.edit(s.draftId, s.version ?? 0, patch);
        if (!alive.current) return false;
        const saved = { ...state.current.saved };
        for (const k of Object.keys(patch) as (keyof StoryFields)[]) {
          (saved as Record<string, unknown>)[k] = sent[k];
        }
        commit({ ...state.current, version, saved });
      } catch (err) {
        if (!alive.current) return false;
        // Changed elsewhere: the one check (REQ-SAV-001, KC-24). Saving goes on only when nothing
        // this page wrote, chose or knew of the picture changed; never a merge.
        if (err instanceof StaleVersion) {
          // Refused again after the check said nothing changed: ask to reload.
          if (retried) {
            stop();
            return false;
          }
          const outcome = await whenStale();
          if (!alive.current || outcome !== 'same') return false;
          retried = true;
          round--; // the try again doesn't use up a round
          continue;
        }
        if (err instanceof ApiUserProblem && err.code === 'story_locked') {
          // Locked: it was submitted, e.g. by a submission whose answer was lost. If so,
          // there is nothing left to save here: say so (the flow shows "Thank you").
          const story = await api.story(s.draftId);
          if (!alive.current) return false;
          if (story.status !== 'editing') {
            removeStored(owner, s.draftId);
            try {
              window.sessionStorage.removeItem(SUBMIT_KEY(owner, s.draftId));
            } catch {
              // nothing to do
            }
            setStatus('submitted');
            return false;
          }
        }
        throw err;
      }
    }
    return !dirty(state.current);
  }, [api, commit, owner, stop, whenStale]);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (conflict.current) return false;
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const run = (async () => {
      let ok = false;
      do {
        again.current = false;
        try {
          ok = await saveOnce();
          setError(null);
          setErrorReference(null);
          setAgreementNeeded(null);
        } catch (err) {
          ok = false;
          if (err instanceof ApiUserProblem && err.code === 'themes_changed') {
            // No attempt to keep the choice; the person chooses again.
            commit({
              ...state.current,
              local: { ...state.current.local, themeIds: [] },
            });
            setThemesChanged((n) => n + 1);
          }
          const needs =
            err instanceof ApiUserProblem
              ? err.code === 'testimony_consent_required'
                ? 'testimony-consent'
                : err.code === 'terms_agreement_required'
                  ? 'terms-of-use'
                  : null
              : null;
          setAgreementNeeded(needs);
          setErrorReference(
            !needs && isSystemError(err)
              ? (referenceOf(err) ?? newReference())
              : null,
          );
          setNoAnswer(isNoAnswer(err));
          if (err instanceof ApiUserUnavailable) {
            setStatus('offline');
          } else {
            setStatus('error');
            setError(
              needs
                ? 'Your story is kept on this device. Please agree to the latest version to save it.'
                : plainMessage(
                    err,
                    'Your story couldn’t be saved. It’s kept on this device; try again.',
                    'Your story is kept on this device.',
                  ),
            );
          }
          return false;
        }
      } while (again.current && alive.current && !conflict.current);
      return ok;
    })();
    running.current = run;
    try {
      return await run;
    } finally {
      running.current = null;
    }
  }, [commit, saveOnce]);

  const update = useCallback(
    (change: Partial<StoryFields>) => {
      const s = state.current;
      commit({ ...s, local: { ...s.local, ...change } });
      // Asked to reload: the text stays on screen, and nothing is saved until then.
      if (conflict.current) return;
      setStatus(s.draftId ? 'saving' : 'unsaved');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
    },
    [commit, flush],
  );

  const load = useCallback(
    async (id: string): Promise<boolean> => {
      if (!api) return false;
      if (id !== state.current.draftId) {
        generation.current++;
        conflict.current = false;
        unread.current = false;
      } else if (conflict.current) {
        // Asked to reload: only Reload replaces what's on screen (a panel's own re-read waits).
        return true;
      }
      const story = await api.story(id);
      if (!alive.current) return false;
      if (story.status !== 'editing') {
        removeStored(owner, id);
        try {
          window.sessionStorage.removeItem(SUBMIT_KEY(owner, id));
        } catch {
          // nothing to do
        }
        return false;
      }
      setSubmittedBefore(!!story.submittedAt);
      const server = fieldsOf(story);
      const stored = readStored(owner, id);
      if (!stored) {
        commit({
          draftId: id,
          version: story.version,
          saved: server,
          local: server,
          createKey: null,
          createSent: null,
          format: story.primaryFormat,
          picture: story.image?.path ?? null,
        });
        setStatus('saved');
        return true;
      }
      // Text from before a reload: carry on from it. If the story changed since and this tab
      // has unsaved changes, the same check as after a 412 (KC-24): only a version moved on by
      // something else carries on; anything changed asks to reload. With none, show the latest.
      commit({ ...stored, draftId: id, format: story.primaryFormat });
      if (stored.version !== story.version) {
        if (dirty(state.current)) {
          if (!unchangedSince(story, stored.saved, stored.picture)) {
            stop();
            return true;
          }
          commit({ ...state.current, version: story.version });
        } else {
          commit({
            ...state.current,
            local: server,
            saved: server,
            version: story.version,
            picture: story.image?.path ?? null,
          });
        }
      }
      setStatus(dirty(state.current) ? 'saving' : 'saved');
      if (dirty(state.current)) void flush();
      return true;
    },
    [api, commit, flush, owner, stop],
  );

  const reload = useCallback(async () => {
    const id = state.current.draftId;
    if (!api || !id) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    let story;
    try {
      story = await api.story(id);
    } catch (err) {
      if (!alive.current) return;
      // Still asked to reload: the text on screen stays, with why it couldn't load.
      setError(
        plainMessage(
          err,
          'The latest version couldn’t be loaded. Please try again.',
        ),
      );
      setErrorReference(
        isSystemError(err) ? (referenceOf(err) ?? newReference()) : null,
      );
      setNoAnswer(isNoAnswer(err));
      return;
    }
    if (!alive.current) return;
    setError(null);
    setErrorReference(null);
    setNoAnswer(false);
    conflict.current = false;
    unread.current = false;
    if (story.status !== 'editing') {
      // Submitted meanwhile (e.g. from the other tab): nothing is left to edit here.
      removeStored(owner, id);
      try {
        window.sessionStorage.removeItem(SUBMIT_KEY(owner, id));
      } catch {
        // nothing to do
      }
      setStatus('submitted');
      return;
    }
    setSubmittedBefore(!!story.submittedAt);
    const server = fieldsOf(story);
    commit({
      ...state.current,
      local: server,
      saved: server,
      version: story.version,
      picture: story.image?.path ?? null,
    });
    setReloads((n) => n + 1);
    setStatus('saved');
  }, [api, commit, owner]);

  const forget = useCallback(() => {
    removeStored(owner, state.current.draftId);
    removeStored(owner, null);
  }, [owner]);

  const keptSubmit = useCallback(
    (draftId: string, version: number): SubmitAttempt | null => {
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
    },
    [owner],
  );

  const beginSubmit = useCallback(
    (
      draftId: string,
      version: number,
      share?: SocialMediaSharing,
    ): SubmitAttempt => {
      const key = SUBMIT_KEY(owner, draftId);
      // A submission whose outcome is unknown is sent again exactly as it was.
      const kept = keptSubmit(draftId, version);
      if (kept) return kept;
      const attempt: SubmitAttempt = {
        key: newIdempotencyKey(),
        draftId,
        version,
        ...(share ? { share } : {}),
      };
      try {
        window.sessionStorage.setItem(key, JSON.stringify(attempt));
      } catch {
        // storage blocked: kept for this call only
      }
      return attempt;
    },
    [owner, keptSubmit],
  );

  const settleSubmit = useCallback(
    (draftId: string) => {
      try {
        window.sessionStorage.removeItem(SUBMIT_KEY(owner, draftId));
      } catch {
        // nothing to do
      }
    },
    [owner],
  );

  const setFormat = useCallback(
    (format: StoryFormat) => {
      if (!state.current.draftId) commit({ ...state.current, format });
    },
    [commit],
  );

  const knowPicture = useCallback(
    (path: string | null) => commit({ ...state.current, picture: path }),
    [commit],
  );

  const setVersion = useCallback(
    (version: number) => commit({ ...state.current, version }),
    [commit],
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  return {
    draftId: state.current.draftId,
    generation: generation.current,
    version: state.current.version,
    format: state.current.format ?? 'written',
    setFormat,
    fields: state.current.local,
    status,
    submittedBefore,
    error,
    errorReference,
    noAnswer,
    themesChanged,
    agreementNeeded,
    update,
    flush,
    load,
    reload,
    reloads,
    conflicted: () => conflict.current,
    changedElsewhere: stop,
    whenStale,
    knowPicture,
    forget,
    setVersion,
    beginSubmit,
    keptSubmit,
    settleSubmit,
    current: () => ({
      draftId: state.current.draftId,
      version: state.current.version,
    }),
  };
}
