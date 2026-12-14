import { type MutableRefObject, useCallback, useRef, useState } from 'react';
import { ApiUserProblem, ApiUserUnavailable } from '@/lib/api-user';
import { MAX_TRIES } from '@/lib/retries';
import { keepUnsaved } from './draft-kept';
import { readFailure, saveDraft, unchangedSince } from './draft-save';
import {
  dirty,
  forgetSubmitted,
  readStored,
  removeStored,
  type Stored,
  writeStored,
} from './draft-storage';
import { fieldsOf, type ShareApi, type StoryFields } from './share-api';

/**
 * A draft put away by "Share my …" while its last changes hadn't reached us (REQ-SHR-169,
 * REQ-SHR-170, DH4): they stay in this tab's storage under its id (REQ-SHR-034), and the new
 * story's first step offers to send them, by the same save as the open draft's (draft-save.ts)
 * on that copy alone. Kept out of use-draft.ts, which only reports its saves' failures here.
 */
export interface Unsent {
  draftId: string;
  /** The last failed save's error: its reference goes under the notice. */
  error: unknown;
  /**
   * Refused as changed elsewhere (REQ-SAV-001, REQ-ERR-016): the notice asks to reload and
   * nothing of it is sent again.
   */
  changed?: boolean;
  /**
   * Refused, and the one check after it couldn't read the story: why, with that read's reference,
   * shown with the ask to reload (as for the open draft, REQ-ERR-016).
   */
  unread?: { message: string; reference: string | null };
  /** The latest version read by the check that found the change, if any (for Reload). */
  latest?: StoryFields;
}

/** What the new story's first step shows (unsent-notice.tsx). */
export interface UnsentNotice {
  /** Null when there is nothing to say, or that draft is open again. */
  shown: Unsent | null;
  /** Its Try again is under way: kept here, so the notice shown again still knows (one save). */
  busy: boolean;
  /** The notice's Try again: sends that draft's kept copy. */
  tryAgain: () => Promise<void>;
  /**
   * The notice's Reload, once changed elsewhere: that draft's unsaved title and text go to its
   * "Your unsaved changes" (REQ-SAV-006), and its kept copy goes (REQ-SAV-001).
   */
  reload: () => Promise<void>;
}

/** The quiet tries after "Share my …" share at most this long, in all (REQ-SHR-169, DH11). */
export const QUIET_MS = 10_000;

/**
 * Whether a failed save may pass by itself (no answer, a server error, the database restarting),
 * so it is tried again quietly; a refusal is not (REQ-ERR-038).
 */
const passesByItself = (err: unknown): boolean =>
  err instanceof ApiUserUnavailable ||
  (err instanceof ApiUserProblem && err.status >= 500);

type Sent =
  | { outcome: 'sent' | 'kept' }
  | { outcome: 'changed'; unread?: Unsent['unread']; latest?: StoryFields };

/**
 * Sends the kept copy of draft `draftId` (not the one open). Answers `sent` when nothing of it is
 * left to send (sent, nothing kept, or submitted meanwhile), `changed` when the story changed
 * elsewhere or the check after a refusal couldn't read it, `kept` when it can't be sent as it is
 * (a cleared title). Throws a failure to show.
 */
export async function sendKept(
  api: ShareApi,
  owner: string,
  draftId: string,
  alive: MutableRefObject<boolean>,
): Promise<Sent> {
  const kept = readStored(owner, draftId);
  if (!kept || !dirty(kept)) return { outcome: 'sent' };
  const state = { current: kept };
  const conflict = { current: false };
  let unread: Unsent['unread'];
  let latest: StoryFields | undefined;
  /**
   * What an answer says (version, what the server has) goes on top of this tab's copy as it is
   * now, so words written there since this save read it stay (REQ-SHR-034).
   */
  const commit = (next: Stored) => {
    const now = readStored(owner, draftId) ?? next;
    state.current = { ...now, version: next.version, saved: next.saved };
    if (dirty(state.current)) writeStored(owner, state.current);
    else removeStored(owner, draftId);
  };
  const saved = await saveDraft({
    api,
    owner,
    state,
    alive,
    conflict,
    generation: { current: 0 },
    commit,
    setStatus: () => undefined,
    stop: () => {
      conflict.current = true;
    },
    // The one check (REQ-SAV-001, KC-24), as for the open draft: only a version moved on by
    // something else is sent again. A read that fails keeps the ask to reload (nothing more of
    // this draft is sent), shown with that read's message and reference (REQ-ERR-016).
    whenStale: async () => {
      let story;
      try {
        story = await api.story(draftId);
      } catch (err) {
        conflict.current = true;
        unread = readFailure(err);
        return 'unreadable';
      }
      if (!alive.current) return 'unreadable';
      if (story.status !== 'editing') {
        forgetSubmitted(owner, draftId);
        return 'submitted';
      }
      const s = state.current;
      if (unchangedSince(story, s.saved, s.picture)) {
        commit({ ...s, version: story.version });
        return 'same';
      }
      conflict.current = true;
      latest = fieldsOf(story);
      return 'changed';
    },
  });
  if (conflict.current) return { outcome: 'changed', unread, latest };
  return { outcome: saved || !readStored(owner, draftId) ? 'sent' : 'kept' };
}

/**
 * The draft hook's part in REQ-SHR-169 and REQ-SHR-170. `watch` wraps each save of the open
 * draft, keeping its failure and a way to cancel it; `put` saves it before a new story starts, tried
 * again quietly while the failure may pass by itself (three tries in all, REQ-ERR-033) and within
 * QUIET_MS in all (DH11), and keeps the notice if it fails. `story` reads a draft to carry on:
 * after any save of it still under way, so there is only ever one save of a draft, and the read
 * has what it saved.
 */
export function useUnsent(
  api: ShareApi | null,
  owner: string,
  {
    state,
    alive,
    conflict,
    resend,
  }: {
    state: MutableRefObject<Stored>;
    alive: MutableRefObject<boolean>;
    conflict: MutableRefObject<boolean>;
    /** Back online meanwhile (draft-online.ts): a save stopped at the time limit isn't sent again. */
    resend: MutableRefObject<boolean>;
  },
) {
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  const failed = useRef<unknown>(null);
  /** Each draft's last failed save (`watch`), for a save that answers after the notice shows. */
  const failedOf = useRef(new Map<string, unknown>());
  /** Cancels the open draft's save under way (`watch`): the quiet tries' time limit. */
  const cancel = useRef<AbortController | null>(null);
  /**
   * The quiet tries' saves left (`put`): one budget for every save of the draft meanwhile, the
   * one already under way and back online's resend included (REQ-SHR-169). Null outside them.
   */
  const budget = useRef<number | null>(null);
  /**
   * Each draft's check after a refused save that couldn't read the story (`readFailed`), even one
   * ending after the quiet tries: the notice asks to reload with why (REQ-ERR-016).
   */
  const unreadOf = useRef(new Map<string, Unsent['unread']>());
  /**
   * The save of each draft under way once it is put away (the notice's, or a quiet try still
   * running at the time limit): one per draft, kept with this hook (not the notice, which goes when
   * the step changes), so Try again pressed again and carrying the draft on join it.
   */
  const sending = useRef(new Map<string, Promise<unknown>>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  /** `run` is draft `id`'s one save under way until it ends; Try again shows busy meanwhile. */
  const hold = useCallback(<T>(id: string, run: Promise<T>): Promise<T> => {
    sending.current.set(id, run);
    setBusy((b) => new Set(b).add(id));
    const done = () => {
      if (sending.current.get(id) === run) sending.current.delete(id);
      setBusy((b) => {
        const next = new Set(b);
        next.delete(id);
        return next;
      });
    };
    run.then(done, done);
    return run;
  }, []);

  const watch = useCallback(
    (save: (signal: AbortSignal) => Promise<boolean>) => {
      const id = state.current.draftId;
      // The quiet tries' budget spent: no further save; the last failure stands.
      if (budget.current !== null && budget.current <= 0) {
        resend.current = false;
        return failed.current
          ? Promise.reject(failed.current)
          : Promise.resolve(false);
      }
      if (budget.current !== null) budget.current--;
      const mine = new AbortController();
      cancel.current = mine;
      return save(mine.signal)
        .catch((err: unknown) => {
          failed.current = err;
          if (id) failedOf.current.set(id, err);
          throw err;
        })
        .finally(() => {
          if (cancel.current === mine) cancel.current = null;
        });
    },
    [resend, state],
  );

  /**
   * The check after draft `id`'s refused save couldn't read it (draft-stale.ts). A check that
   * began before "Share my …" may end after: that draft's notice, if shown, says why.
   */
  const readFailed = useCallback((id: string, err: unknown) => {
    const unread = readFailure(err);
    unreadOf.current.set(id, unread);
    setUnsent((u) => (u?.draftId === id ? { ...u, changed: true, unread } : u));
  }, []);

  /** Another quiet try may start: tries left, not refused, and a failure that may pass by itself. */
  const another = useCallback(
    () =>
      (budget.current ?? 0) > 0 &&
      !conflict.current &&
      passesByItself(failed.current),
    [conflict],
  );

  /** What a save of draft `id` still under way at the time limit ended with goes to its notice. */
  const ended = useCallback((id: string, ok: boolean) => {
    setUnsent((u) => {
      if (u?.draftId !== id) return u;
      const unread = unreadOf.current.get(id);
      if (unread) return { ...u, changed: true, unread };
      if (u.changed) return u;
      return ok ? null : { ...u, error: failedOf.current.get(id) ?? u.error };
    });
  }, []);

  const put = useCallback(
    async (flush: () => Promise<boolean>, still: () => boolean) => {
      failed.current = null;
      const id = state.current.draftId;
      // A read that failed while the ask to reload stands (the latch) is still why: kept.
      if (id && !conflict.current) unreadOf.current.delete(id);
      // A save already under way is the first of the three tries.
      budget.current = cancel.current ? MAX_TRIES - 1 : MAX_TRIES;
      // The time limit cancels the save under way: it counts as no answer, with its reference.
      let over = false;
      let timeUp = () => undefined as void;
      const limit = new Promise<false>((r) => (timeUp = () => r(false)));
      const timer = setTimeout(() => {
        over = true;
        budget.current = 0;
        resend.current = false;
        cancel.current?.abort();
        timeUp();
      }, QUIET_MS);
      const attempt = async () => {
        const run = flush();
        const sent = await Promise.race([run, limit]);
        // Still under way at the time limit (e.g. its check after a refusal): it stays that
        // draft's one save, and what it ends with updates the notice.
        if (over && id && !sending.current.has(id))
          void hold(id, run).then((ok) => ended(id, ok));
        return sent;
      };
      let sent = false;
      try {
        sent = await attempt();
        while (!sent && !over && still() && another()) sent = await attempt();
      } finally {
        clearTimeout(timer);
        budget.current = null;
      }
      if (!still()) return;
      // Only a save that failed, ran out of time or was refused as changed elsewhere is said,
      // not words kept for another reason (a cleared title).
      const left = state.current;
      const said = !sent && (failed.current || conflict.current || over);
      setUnsent(
        said && left.draftId && dirty(left)
          ? {
              draftId: left.draftId,
              error: failed.current,
              changed: conflict.current,
              unread: unreadOf.current.get(left.draftId),
            }
          : null,
      );
    },
    [another, conflict, ended, hold, resend, state],
  );

  const tryAgain = useCallback(async () => {
    const was = unsent;
    if (!api || !was || was.changed) return;
    const id = was.draftId;
    const under = sending.current.get(id);
    if (under) {
      await under.catch(() => undefined);
      return;
    }
    const run = hold(id, sendKept(api, owner, id, alive));
    try {
      const sent = await run;
      if (sent.outcome === 'kept') return;
      setUnsent((u) =>
        u === was
          ? sent.outcome === 'changed'
            ? {
                ...was,
                changed: true,
                unread: sent.unread,
                latest: sent.latest,
              }
            : null
          : u,
      );
    } catch (error) {
      setUnsent((u) => (u === was ? { ...was, error } : u));
    }
  }, [alive, api, hold, owner, unsent]);

  const reload = useCallback(async () => {
    const was = unsent;
    if (!was?.changed) return;
    const kept = readStored(owner, was.draftId);
    // Not read since the refusal: what this tab last saved stands for the latest.
    if (kept) keepUnsaved(owner, was.draftId, kept, was.latest ?? kept.saved);
    removeStored(owner, was.draftId);
    setUnsent((u) => (u === was ? null : u));
  }, [owner, unsent]);

  const story = useCallback(async (from: ShareApi, id: string) => {
    const under = sending.current.get(id);
    if (under) await under.catch(() => undefined);
    return from.story(id);
  }, []);

  // Carried on from "Your drafts": the page saves its kept copy now, not the notice.
  const shown =
    unsent && unsent.draftId !== state.current.draftId ? unsent : null;
  return {
    watch,
    put,
    story,
    readFailed,
    notice: {
      shown,
      busy: !!shown && busy.has(shown.draftId),
      tryAgain,
      reload,
    } as UnsentNotice,
  };
}
