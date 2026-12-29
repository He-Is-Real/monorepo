'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiUserProblem, ApiUserUnavailable, isNoAnswer } from '@/lib/api-user';
import {
  forgetShareStorageExcept,
  holdOf,
  type ShareHold,
} from '@/lib/share-storage';
import { useWhenStale } from './draft-stale';
import { useKeptChanges } from './draft-kept';
import { useCatchUp } from './draft-catch-up';
import { idOf, noteSaved } from './draft-known';
import { useLastRead } from './draft-last-read';
import { useFirstSave, wholeButUnsaved } from './draft-first-save';
import { useFlushByItself, useSaveByItself } from './draft-online';
import type { Draft, SaveStatus } from './draft-types';
import { noteChanged, personActed, startAfresh } from './draft-retry';
import { useUnsent } from './draft-unsent';
import {
  withCreateKey,
  canCreate,
  readFailure,
  saveDraft,
  asRead,
  saveFailure,
  unchangedSince,
} from './draft-save';
import {
  type Commit,
  dirty,
  forgetSubmitted,
  NOTHING_TYPED,
  readRefusal,
  removeRefusal,
  readStored,
  removeStored,
  type Stored,
  writeStored,
} from './draft-storage';
import { useSubmitAttempts } from './use-submit-attempts';
import {
  fieldsOf,
  type MyStory,
  type ShareApi,
  type StoryFields,
  type StoryFormat,
} from './share-api';
import {
  type DraftToken,
  isCurrent as isCurrentOf,
  type OpenDraft,
  tokenOf,
} from './draft-token';

/**
 * A written draft and its autosave (concern C8):
 *
 * - Every change is kept in this tab (share-storage.ts) at once, and stays there until the server
 *   has it: a reload, a crash or api-user being down never loses what the person wrote.
 * - The draft is created (`POST /v1/stories`, one Idempotency-Key kept across retries) once it
 *   has a title and some text: nothing is stored on the server before that.
 * - Then each pause in typing sends the changed fields as a merge patch with `If-Match`.
 * - A `412` (another tab, or a background write) stops autosaving and asks the person to reload
 *   (REQ-SAV-001): nothing is merged or overwritten. The text on screen stays until they press
 *   Reload, which puts the server's latest version on the page and keeps this page's unsaved
 *   title and text beside it, in "Your unsaved changes" (REQ-SAV-006, DH8; draft-kept.ts).
 * - Kept changes are saved by themselves when the browser is back online, and a save that failed
 *   on our side is tried again (REQ-SAV-007, REQ-SAV-009; draft-online.ts, draft-retry.ts); one
 *   refused is not, until the person acts (REQ-ERR-038).
 */

export type { SubmitAttempt } from './draft-storage';
export type { DraftToken } from './draft-token';
export { canCreate, unchangedSince } from './draft-save';
export type { Draft, SaveStatus, StaleOutcome } from './draft-types';

const DEBOUNCE_MS = 1200;

/** `owner`: the signed-in person's Clerk user id. */
export function useDraft(api: ShareApi | null, owner: string): Draft {
  const state = useRef<Stored>(NOTHING_TYPED);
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
  const kept = useKeptChanges(owner, state.current.draftId);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = useRef<Promise<boolean> | null>(null);
  const again = useRef(false);
  /**
   * The browser came back online while a save was on its way (draft-online.ts): if that save
   * then gets no answer, it goes once more by itself (REQ-SAV-007). Each save started clears it,
   * so one time back online sends at most one more save.
   */
  const resend = useRef(false);
  /**
   * False once this flow is gone (the page left, or another person signed in: the flow is keyed
   * by its owner). A save still on its way then stops where it is: no further request, and
   * nothing written to this tab's storage for a person who has left (Codex #118 round 4).
   */
  const alive = useRef(true);
  /** Shown again while a page's resend sends this draft: no edits or saves (draft-catch-up.ts). */
  const catching = useRef(false);
  const wait = useRef<() => boolean>(() => false);
  const others = useRef<() => Promise<void> | null>(() => null);
  const generation = useRef(0);
  const away = useUnsent(api, owner, { state, alive, conflict, resend });
  /** Steps on with each `load` and `startNew`: an overtaken `load` or `startNew` does nothing. */
  const intent = useRef(0);
  const asked = useLastRead(intent);
  /**
   * The one guard (draft-token.ts): every await below takes a token when it starts and asks
   * `isCurrent` before it writes state, status, an error or this tab's copy of the open draft.
   */
  const open = useRef<OpenDraft>({ owner, state, generation, alive }).current;
  open.owner = owner;
  const token = useCallback(() => tokenOf(open), [open]);
  const isCurrent = useCallback(
    (t: DraftToken) => isCurrentOf(open, t),
    [open],
  );

  const commit = useCallback<Commit>(
    (to, hold) => {
      const next = withCreateKey(to);
      state.current = next;
      if (dirty(next) || !next.draftId) writeStored(hold, next);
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
    const id = state.current.draftId;
    if (id) noteChanged(holdOf(owner), id);
    setStatus('conflict');
  }, [owner]);

  /** Why the story couldn't be read (with the conflict, or on Reload), or null: it could. */
  const showRead = useCallback((err: unknown) => {
    const read = err === null ? null : readFailure(err);
    setError(read?.message ?? null);
    setErrorReference(read?.reference ?? null);
    setNoAnswer(err !== null && isNoAnswer(err));
  }, []);

  const { whenStale, checking, unread } = useWhenStale({
    api,
    owner,
    state,
    alive,
    conflict,
    again,
    timer,
    token,
    isCurrent,
    commit,
    setStatus,
    showRead,
    readFailed: away.readFailed,
    stop,
  });

  // A new draft's text from before a reload, in this tab.
  useEffect(() => {
    forgetShareStorageExcept(owner);
    const stored = readStored(owner, null);
    if (stored && !state.current.draftId) {
      commit(stored, holdOf(owner));
      setStatus(canCreate(stored.local, stored.format) ? 'unsaved' : 'idle');
    }
  }, [commit, owner]);

  const saveOnce = useCallback(
    async (signal?: AbortSignal): Promise<boolean> =>
      api
        ? saveDraft({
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
          })
        : false,
    [api, commit, owner, stop, whenStale],
  );

  /** A failed save's message, its reference, and the agreement it waits for. */
  const showFailure = useCallback((err: unknown) => {
    const failed = saveFailure(err);
    setAgreementNeeded(failed.needs);
    setErrorReference(failed.reference);
    setNoAnswer(isNoAnswer(err));
    if (err instanceof ApiUserUnavailable) {
      setStatus('offline');
    } else {
      setStatus('error');
      setError(failed.message);
    }
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (conflict.current || wait.current()) return false;
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const run = (async () => {
      let ok = false;
      do {
        again.current = false;
        resend.current = false;
        // Another draft opened meanwhile: this save's answer isn't the open draft's to show
        // (a save the open draft asked for still goes: the loop's condition).
        const mine = token();
        setAgreementNeeded(null); // refused again, it asks again
        try {
          ok = await away.watch(saveOnce);
          if (!isCurrent(mine)) {
            ok = false;
            continue;
          }
          // Asked to reload: the check said why, with a read that failed (REQ-ERR-016); kept.
          if (!conflict.current) showRead(null);
        } catch (err) {
          ok = false;
          if (!isCurrent(mine)) continue;
          // Sent before the browser was back online, and no answer: once more, as the same save
          // (its version, If-Match), unless the browser is offline again.
          if (
            err instanceof ApiUserUnavailable &&
            resend.current &&
            navigator.onLine
          ) {
            startAfresh(owner, idOf(owner, state.current));
            again.current = true;
            continue;
          }
          if (err instanceof ApiUserProblem && err.code === 'themes_changed') {
            // No attempt to keep the choice; the person chooses again.
            commit(
              {
                ...state.current,
                local: { ...state.current.local, themeIds: [] },
              },
              mine.hold,
            );
            setThemesChanged((n) => n + 1);
          }
          showFailure(err);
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
  }, [
    commit,
    isCurrent,
    owner,
    saveOnce,
    showFailure,
    showRead,
    token,
    away.watch,
  ]);

  const { beforeNew, moveOn } = useFirstSave({ owner, state, flush, others });

  const flushByItself = useFlushByItself({
    owner,
    state,
    flush,
    setStatus,
    setError,
    showFailure,
  });

  /** Saves once typing pauses: each call starts the pause again. */
  const saveSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [flush]);

  const update = useCallback(
    (change: Partial<StoryFields>) => {
      if (wait.current()) return;
      moveOn();
      const s = state.current;
      commit({ ...s, local: { ...s.local, ...change } }, holdOf(owner));
      // Asked to reload: the text stays on screen, and nothing is saved until then.
      if (conflict.current) return;
      setStatus(s.draftId ? 'saving' : 'unsaved');
      personActed(owner, idOf(owner, s));
      saveSoon();
    },
    [commit, moveOn, owner, saveSoon],
  );

  /**
   * Text kept from before a reload, when the story moved on since: with unsaved changes, the same
   * check as after a 412 (KC-24), which answers false when it asks to reload; with none, the
   * latest is shown.
   */
  const catchUp = useCallback(
    (story: MyStory, stored: Stored, hold: ShareHold): boolean => {
      if (stored.version === story.version) return true;
      const s = state.current;
      if (dirty(s) && !unchangedSince(story, stored.saved, stored.picture)) {
        stop();
        return false;
      }
      // Nothing unsaved: the latest is shown. Else only its version moved on.
      const next = dirty(s)
        ? { ...s, version: story.version }
        : asRead(s, story);
      commit(next, hold);
      return true;
    },
    [commit, stop],
  );

  /** Another draft or a new story replaces the open one: none of its state or timer carries on. */
  const replaced = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    generation.current++;
    conflict.current = false;
    unread.current = false;
    again.current = false;
    // A check for the draft before is never joined by this one's writes; it answers `overtaken`.
    checking.current = null;
    setError(null);
    setErrorReference(null);
    setNoAnswer(false);
    setAgreementNeeded(null);
  }, [checking, unread]);

  /** Puts a draft just read on the page (`load`); false when it has been submitted meanwhile. */
  const install = useCallback(
    (id: string, story: MyStory, hold: ShareHold): boolean => {
      if (story.status !== 'editing') {
        forgetSubmitted(owner, id);
        return false;
      }
      if (id !== state.current.draftId) replaced();
      setSubmittedBefore(!!story.submittedAt);
      const stored = readStored(owner, id);
      if (!stored) {
        const format = story.primaryFormat;
        const none = { createKey: null, createSent: null, format };
        commit(asRead({ ...state.current, draftId: id, ...none }, story), hold);
        noteSaved(hold, id, story.version);
        setStatus('saved');
        return true;
      }
      // Text from before a reload: carry on from it. If the story changed since and this tab
      // has unsaved changes, the same check as after a 412 (KC-24): only a version moved on by
      // something else carries on; anything changed asks to reload. With none, show the latest.
      commit({ ...stored, draftId: id, format: story.primaryFormat }, hold);
      if (!catchUp(story, stored, hold)) return true;
      // On the page now, so this tab knows that version (draft-known.ts). One that changed elsewhere
      // is never noted: a later save would go on from it with this tab's older words.
      noteSaved(hold, id, story.version);
      // Checked just now: nothing of it changed elsewhere after all.
      if (readRefusal(owner, id) === 'changed') {
        startAfresh(owner, id);
        removeRefusal(owner, id);
      }
      setStatus(dirty(state.current) ? 'saving' : 'saved');
      if (dirty(state.current)) void flushByItself();
      return true;
    },
    [catchUp, commit, flushByItself, owner, replaced],
  );

  const load = useCallback(
    (id: string, follow = false) =>
      asked(id, follow, async (mine) => {
        if (!api) return false;
        // Asked to reload: only Reload replaces what's on screen (a panel's own re-read waits).
        if (id === state.current.draftId && conflict.current) return true;
        // An edit still in its pause in typing saves now, as the draft it was typed in: the save
        // starts before the other draft is on the page, and stays with its own (Codex #438 round 2).
        if (id !== state.current.draftId && timer.current) void flush();
        const from = token();
        /** Nothing else was asked for, or put on the page, while this draft was read. */
        const still = () => intent.current === mine && isCurrent(from);
        let story: MyStory;
        try {
          story = await away.story(api, id);
        } catch (err) {
          // Overtaken, or the flow gone: the failure is no longer this page's to show.
          if (!still()) return null;
          throw err;
        }
        if (!alive.current) return false;
        // Another draft or a new story was asked for, or opened, meanwhile: this answer changes nothing.
        if (!still()) return null;
        return install(id, story, from.hold);
      }),
    [api, asked, flush, install, isCurrent, token, away.story],
  );

  const reload = useCallback(async () => {
    const from = token();
    const id = from.id;
    if (!api || !id) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    let story;
    try {
      story = await api.story(id);
    } catch (err) {
      if (!isCurrent(from)) return;
      // Still asked to reload: the text on screen stays, with why it couldn't load.
      showRead(err);
      return;
    }
    if (!alive.current) return;
    if (!isCurrent(from)) {
      // Another draft is open now: the story read is only its own draft's.
      if (story.status !== 'editing') forgetSubmitted(owner, id);
      return;
    }
    showRead(null);
    conflict.current = false;
    unread.current = false;
    if (story.status !== 'editing') {
      // Submitted meanwhile (e.g. from the other tab): nothing is left to edit here.
      forgetSubmitted(owner, id);
      setStatus('submitted');
      return;
    }
    setSubmittedBefore(!!story.submittedAt);
    // The latest wins; this tab's words stay apart.
    kept.keep(from.hold, id, state.current, fieldsOf(story));
    commit(asRead(state.current, story), from.hold);
    setReloads((n) => n + 1);
    setStatus('saved');
  }, [api, commit, isCurrent, kept, owner, showRead, token, unread]);

  const forget = useCallback(
    (draftId: string) => {
      // Sent: its copy, what the tab knew of it and "Your unsaved changes" go. Any story not
      // created yet that the tab keeps is another one.
      forgetSubmitted(owner, draftId);
    },
    [owner],
  );

  const submits = useSubmitAttempts(owner);

  const startNew = useCallback(
    async (format?: StoryFormat): Promise<boolean> => {
      moveOn();
      const waited = format ? beforeNew() : null;
      if (waited) {
        const went = await waited;
        if (went !== 'saved') return went === 'open';
      }
      const mine = ++intent.current;
      if (!state.current.draftId) {
        if (format) {
          // Words that could be a draft by now are one of their own type: a create of them may
          // have reached our server, whatever its answer.
          if (!wholeButUnsaved(state.current))
            commit({ ...state.current, format }, holdOf(owner));
          // Gone on with: words left before their save went (the page left or loaded again in the
          // pause after typing) go now, without another key press.
          if (dirty(state.current)) saveSoon();
        }
        return true;
      }
      // What's typed reaches the server first (the save waiting to start, too); if it can't, it
      // stays on this device under the draft's id, and carrying on with that draft saves it.
      const from = token();
      await away.put(flush, () => intent.current === mine && isCurrent(from));
      // Overtaken meanwhile: another draft or new story asked for, or put on the page.
      if (intent.current !== mine || !isCurrent(from)) return false;
      replaced();
      setSubmittedBefore(false);
      setStatus('idle');
      // Words of a story never saved, left when that draft was opened: they are what is carried
      // on, or saved first, as if it had stayed open (REQ-SHR-034, REQ-SHR-172).
      const left = readStored(owner, null);
      if (left && dirty(left)) {
        commit(left, from.hold);
        return startNew(format);
      }
      commit({ ...NOTHING_TYPED, format: format ?? 'written' }, from.hold);
      return true;
    },
    [
      beforeNew,
      commit,
      flush,
      isCurrent,
      moveOn,
      owner,
      replaced,
      saveSoon,
      token,
      away.put,
    ],
  );

  const knowPicture = useCallback(
    (path: string | null) =>
      commit({ ...state.current, picture: path }, holdOf(owner)),
    [commit, owner],
  );

  const setVersion = useCallback(
    (version: number) => commit({ ...state.current, version }, holdOf(owner)),
    [commit, owner],
  );

  const byItself = useSaveByItself({ owner, state, conflict, resend, flush });
  const hold = { owner, state, alive, catching, conflict, commit };
  const caught = useCatchUp({
    ...hold,
    setStatus,
    load,
    flush: flushByItself,
  });
  wait.current = caught.waiting;
  others.current = caught.ended;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      moveOn();
      if (timer.current) clearTimeout(timer.current);
      // Asked for on its own page: shown again, only the next refusal asks again.
      setAgreementNeeded(null);
    };
  }, []);

  return {
    draftId: state.current.draftId,
    catchingUp: caught.catchingUp,
    openAs: idOf(owner, state.current),
    generation: generation.current,
    version: state.current.version,
    format: state.current.format,
    startNew,
    unsent: away.notice,
    fields: state.current.local,
    status,
    submittedBefore,
    error,
    errorReference,
    noAnswer,
    ...byItself,
    themesChanged,
    agreementNeeded,
    update,
    flush,
    load,
    reload,
    reloads,
    kept,
    conflicted: () => conflict.current,
    changedElsewhere: stop,
    whenStale,
    knowPicture,
    forget,
    setVersion,
    ...submits,
    current: () => ({
      draftId: state.current.draftId,
      version: state.current.version,
    }),
    needsTitle: () =>
      state.current.format !== 'written' && !state.current.local.title.trim(),
    token,
    isCurrent,
  };
}
