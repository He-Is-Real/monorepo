'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiUserProblem, ApiUserUnavailable, isNoAnswer } from '@/lib/api-user';
import {
  forgetShareStorageExcept,
  holdOf,
  type ShareHold,
} from '@/lib/share-storage';
import { useWhenStale } from './draft-stale';
import { type KeptChanges, useKeptChanges } from './draft-kept';
import { useCatchUp } from './draft-catch-up';
import { idOf } from './draft-known';
import { type SavesByItself, useSaveByItself } from './draft-online';
import { startAfresh } from './draft-retry';
import { type UnsentNotice, useUnsent } from './draft-unsent';
import {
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
  readStored,
  removeStored,
  type Stored,
  type SubmitAttempt,
  writeStored,
} from './draft-storage';
import { useSubmitAttempts } from './use-submit-attempts';
import {
  EMPTY_FIELDS,
  fieldsOf,
  type MyStory,
  type ShareApi,
  type SocialMediaSharing,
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
 *   on our side is tried again (REQ-SAV-007, REQ-SAV-009; draft-online.ts, draft-retry.ts).
 */

export type { SubmitAttempt } from './draft-storage';
export type { DraftToken } from './draft-token';
export { canCreate, unchangedSince } from './draft-save';

export type SaveStatus =
  | 'idle' // nothing typed yet
  | 'unsaved' // kept on this device; no draft on the server yet (needs a title and text)
  | 'saving'
  | 'saved'
  | 'offline' // api-user couldn't be reached, or its answer couldn't be read; kept on this device
  | 'conflict' // the story changed elsewhere: the save was refused; the person reloads
  | 'error' // refused (e.g. the weekly limit); `error` says why
  | 'submitted'; // it has been submitted meanwhile (e.g. a submission whose answer was lost)

/** What a write refused as changed elsewhere (`412`) found when the story was read again. */
export type StaleOutcome =
  /** Only something else moved the version on: adopted; the write may go again, once. */
  | 'same'
  /** Its words, themes or picture changed elsewhere: the page asks to reload. */
  | 'changed'
  /** Submitted meanwhile: nothing left to save here. */
  | 'submitted'
  /** The read failed: still asked to reload (Reload reads it again). */
  | 'unreadable'
  /**
   * Another draft or a new story was put on the page while it was read: nothing on the page
   * changed (that draft's copy on this device is checked again when it is carried on).
   */
  | 'overtaken';

export interface Draft extends SavesByItself {
  draftId: string | null;
  /** Shown again while a send of this draft by a page's resend ends: no edits (draft-catch-up.ts). */
  catchingUp: boolean;
  /** The draft's id, or the one its create made (null: not created yet; draft-known.ts). */
  openAs: string | null;
  /**
   * Steps on when another draft or a new story is put on the page (not when it is asked for), never
   * when this draft's first save gives it its id: work waiting on a draft can tell the two apart
   * (Codex #212 round 2), and a save started before then stays with its draft (Codex #438 round 2).
   */
  generation: number;
  version: number | null;
  /** Written, video or audio: chosen at the start, or the loaded draft's. */
  format: StoryFormat;
  /**
   * A new story (Choose's start, in its format; or a visit to the page that carries on no draft).
   * A story not created yet keeps what was typed; a draft already on the server is saved and
   * left as it is, to carry on from "Your drafts", and a new, empty story starts. False (nothing
   * changed) when another draft or new story was asked for while that save was under way.
   */
  startNew: (format?: StoryFormat) => Promise<boolean>;
  /** A draft `startNew` put away whose last changes still haven't reached us (REQ-SHR-170). */
  unsent: UnsentNotice;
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
   * answer was lost went through), and then nothing is kept for it; `null`, changing nothing,
   * when another draft or a new story was asked for while it was read.
   */
  load: (id: string) => Promise<boolean | null>;
  /**
   * After a conflict: reads the story again and puts the server's version on the page; this
   * page's unsaved title and text go to `kept` (REQ-SAV-006). If it can't be read, the conflict
   * stays and `error` says why.
   */
  reload: () => Promise<void>;
  /** "Your unsaved changes": words kept by Reload, until discarded or the story is sent. */
  kept: KeptChanges;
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
  /** After submitting draft `draftId`: forget its copy on this device (any draft, open or not). */
  forget: (draftId: string) => void;
  /** The story's new version after a command (submit) moved it. */
  setVersion: (version: number) => void;
  /** The draft's id and version now (after a save), not as of the last render. */
  current: () => { draftId: string | null; version: number | null };
  /**
   * The draft open now, for async work starting now (draft-token.ts): after each await, the work
   * asks `isCurrent` before it changes anything the page shows.
   */
  token: () => DraftToken;
  /** True while the draft `token` was taken for is still open (and the flow still here). */
  isCurrent: (token: DraftToken) => boolean;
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

const DEBOUNCE_MS = 1200;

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
  const generation = useRef(0);
  const away = useUnsent(api, owner, { state, alive, conflict, resend });
  /** Steps on with each `load` and `startNew`: an overtaken `load` or `startNew` does nothing. */
  const intent = useRef(0);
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
    (next, hold) => {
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
    setStatus('conflict');
  }, []);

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
  }, [commit, isCurrent, owner, saveOnce, showRead, token, away.watch]);

  /** Saves once typing pauses: each call starts the pause again. */
  const saveSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [flush]);

  const update = useCallback(
    (change: Partial<StoryFields>) => {
      if (wait.current()) return;
      const s = state.current;
      commit({ ...s, local: { ...s.local, ...change } }, holdOf(owner));
      // Asked to reload: the text stays on screen, and nothing is saved until then.
      if (conflict.current) return;
      setStatus(s.draftId ? 'saving' : 'unsaved');
      startAfresh(owner, idOf(owner, s));
      saveSoon();
    },
    [commit, owner, saveSoon],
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
        setStatus('saved');
        return true;
      }
      // Text from before a reload: carry on from it. If the story changed since and this tab
      // has unsaved changes, the same check as after a 412 (KC-24): only a version moved on by
      // something else carries on; anything changed asks to reload. With none, show the latest.
      commit({ ...stored, draftId: id, format: story.primaryFormat }, hold);
      if (!catchUp(story, stored, hold)) return true;
      setStatus(dirty(state.current) ? 'saving' : 'saved');
      if (dirty(state.current)) void flush();
      return true;
    },
    [catchUp, commit, flush, owner, replaced],
  );

  const load = useCallback(
    async (id: string): Promise<boolean | null> => {
      if (!api) return false;
      const mine = ++intent.current;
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
    },
    [api, flush, install, isCurrent, token, away.story],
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
      // Sent: its copy, what the tab knew of it and "Your unsaved changes" go.
      forgetSubmitted(owner, draftId);
      // A story not created yet is this draft's own copy only while this draft is open.
      if (state.current.draftId === draftId) removeStored(owner, null);
    },
    [owner],
  );

  const submits = useSubmitAttempts(owner);

  const startNew = useCallback(
    async (format?: StoryFormat): Promise<boolean> => {
      const mine = ++intent.current;
      if (!state.current.draftId) {
        if (format) {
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
      commit(
        {
          draftId: null,
          version: null,
          saved: EMPTY_FIELDS,
          local: EMPTY_FIELDS,
          createKey: null,
          createSent: null,
          format: format ?? 'written',
        },
        from.hold,
      );
      return true;
    },
    [commit, flush, isCurrent, owner, replaced, saveSoon, token, away.put],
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
  const caught = useCatchUp({ ...hold, setStatus, load, flush });
  wait.current = caught.waiting;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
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
    format: state.current.format ?? 'written',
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
    token,
    isCurrent,
  };
}
