import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { MAX_TRIES } from '@/lib/retries';
import { holdOf, type ShareHold, stillHeld } from '@/lib/share-storage';
import { keepUnsaved } from './draft-kept';
import { noteSaved } from './draft-known';
import { readFailure, saveDraft, unchangedSince } from './draft-save';
import {
  lastFailure,
  passesByItself,
  startAfresh,
  stopTrying,
  triesLeft,
} from './draft-retry';
import { follow, onSendEnded, pageSaves, track, underway } from './draft-sends';
import {
  dirty,
  forgetSubmitted,
  readKnown,
  readNew,
  readStored,
  removeRefusal,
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

/** What a send of a kept copy ended with; `last` is that copy as it ended (id, version, saved). */
export type Sent = (
  | { outcome: 'sent' | 'kept' }
  | { outcome: 'changed'; unread?: Unsent['unread']; latest?: StoryFields }
) & { last?: Stored };

/**
 * Sends the kept copy of draft `draftId` (not the one open; null: a story not created yet, which
 * the usual create makes). Answers `sent` when nothing of it is left to send (sent, nothing kept,
 * or submitted meanwhile), `changed` when the story changed elsewhere or the check after a
 * refusal couldn't read it, `kept` when it can't be sent as it is (a cleared title). Throws a
 * failure to show.
 */
export async function sendKept(
  api: ShareApi,
  owner: string,
  draftId: string | null,
  alive: MutableRefObject<boolean>,
): Promise<Sent> {
  const kept = readStored(owner, draftId);
  if (!kept || !dirty(kept)) return { outcome: 'sent' };
  // Every write this send makes carries what it was taken with (share-storage.ts).
  const hold = holdOf(owner);
  const state = { current: kept };
  const conflict = { current: false };
  let unread: Unsent['unread'];
  let latest: StoryFields | undefined;
  /**
   * What an answer says (id once created, version, what the server has, a create's key) goes on
   * top of this tab's copy as it is now, so words written there since this save read it stay
   * (REQ-SHR-034).
   */
  const commit = (next: Stored, from: ShareHold) => {
    const was = state.current.draftId;
    const kept =
      was === null
        ? readNew(owner, state.current.createKey)
        : readStored(owner, was);
    const now = (next.draftId === was && kept) || next;
    const { draftId, version, saved, createKey, createSent } = next;
    state.current = { ...now, draftId, version, saved, createKey, createSent };
    // Another story not created yet has taken this one's place in the tab: it stays.
    if (draftId === null && !kept && readStored(owner, null)) return;
    if (dirty(state.current)) writeStored(from, state.current);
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
      const id = state.current.draftId;
      if (!id) return 'unreadable';
      let story;
      try {
        story = await api.story(id);
      } catch (err) {
        conflict.current = true;
        unread = readFailure(err);
        return 'unreadable';
      }
      if (!alive.current || !stillHeld(hold)) return 'unreadable';
      if (story.status !== 'editing') {
        forgetSubmitted(owner, id);
        return 'submitted';
      }
      const s = state.current;
      if (unchangedSince(story, s.saved, s.picture)) {
        removeRefusal(owner, id);
        commit({ ...s, version: story.version }, hold);
        return 'same';
      }
      conflict.current = true;
      latest = fieldsOf(story);
      return 'changed';
    },
  });
  const last = state.current;
  if (conflict.current) return { outcome: 'changed', unread, latest, last };
  const gone = !readStored(owner, last.draftId);
  return { outcome: saved || gone ? 'sent' : 'kept', last };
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
   * The save of each draft under way once it is put away (the notice's, a quiet try still running
   * at the time limit, or a page's resend when back online): one per draft (draft-sends.ts, not the
   * notice, which goes when the step changes), so Try again pressed again and carrying the draft
   * on join it.
   */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  /** Try again shows busy until `run`, a save of draft `id`, ends. */
  const busyWhile = useCallback(
    <T>(id: string, run: Promise<T>): Promise<T> => {
      setBusy((b) => new Set(b).add(id));
      const done = () => {
        setBusy((b) => {
          const next = new Set(b);
          next.delete(id);
          return next;
        });
      };
      run.then(done, done);
      return run;
    },
    [],
  );

  // A save of a put-away draft that ended elsewhere (a page's resend when back online): the
  // notice says what it ended with, as for its own Try again.
  useEffect(
    () =>
      onSendEnded((who, id, result) => {
        const sent = result as Sent | undefined;
        if (who !== owner || !id || !sent?.outcome || sent.outcome === 'kept')
          return;
        setUnsent((u) =>
          u?.draftId !== id
            ? u
            : sent.outcome === 'changed'
              ? {
                  ...u,
                  changed: true,
                  unread: sent.unread,
                  latest: sent.latest,
                }
              : null,
        );
      }),
    [owner],
  );

  const watch = useCallback(
    (save: (signal: AbortSignal) => Promise<boolean>) => {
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
      const id = state.current.draftId;
      // A save of this draft already under way elsewhere (a put-away draft's Try again): this
      // one waits for it. The share page shown again waits before it takes edits at all
      // (draft-catch-up.ts), so the page never saves over a send it didn't start.
      const under = underway(owner, id);
      const ready = under
        ? under.then(
            () => undefined,
            () => undefined,
          )
        : Promise.resolve();
      // This save is that draft's one under way too, so a page's resend joins it, under its id
      // once it has one.
      const run = ready.then(() => {
        const now = state.current.draftId;
        if (now !== null) follow(owner, id, now);
        return save(mine.signal);
      });
      pageSaves.add(run);
      return track(owner, id, run)
        .catch((err: unknown) => {
          failed.current = err;
          if (id) failedOf.current.set(id, err);
          throw err;
        })
        .finally(() => {
          if (cancel.current === mine) cancel.current = null;
        });
    },
    [conflict, owner, resend, state],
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

  /**
   * What "Share my …" leaves behind once its quiet tries ended: the notice, only for a save that
   * failed, ran out of time or tries, or was refused, not for words kept for another reason (a
   * cleared title).
   */
  const leftUnsent = useCallback(
    (sent: boolean, over: boolean) => {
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
    [conflict, state],
  );

  /**
   * The quiet tries' saves left. A draft's three tries are counted once, whoever sent them
   * (draft-retry.ts): those made since its words were typed, and a save already under way, count
   * here too. Answers whether none is left: the last failure stands.
   */
  const startTries = useCallback(
    (id: string | null): boolean => {
      const most = cancel.current ? MAX_TRIES - 1 : MAX_TRIES;
      budget.current = Math.min(triesLeft(owner, id), most);
      failed.current = lastFailure(owner, id) ?? null;
      return budget.current === 0 && !cancel.current;
    },
    [owner],
  );

  const put = useCallback(
    async (flush: () => Promise<boolean>, still: () => boolean) => {
      const id = state.current.draftId;
      // Deleted or sent since (from another page of this tab): nothing of it is left to save.
      if (id && !readKnown(owner, id)) return;
      // A read that failed while the ask to reload stands (the latch) is still why: kept.
      if (id && !conflict.current) unreadOf.current.delete(id);
      const spent = startTries(id);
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
        // Still under way at the time limit (e.g. its check after a refusal): what it ends with
        // updates the notice. It is that draft's one save already (`watch`).
        if (over && id) void busyWhile(id, run).then((ok) => ended(id, ok));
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
      // Those were its three tries (REQ-ERR-033): the notice's Try again starts afresh.
      if (!sent && id) stopTrying(owner, id);
      if (still()) leftUnsent(sent, over || spent);
    },
    [
      another,
      conflict,
      busyWhile,
      ended,
      leftUnsent,
      owner,
      resend,
      startTries,
      state,
    ],
  );

  const tryAgain = useCallback(async () => {
    const was = unsent;
    if (!api || !was || was.changed) return;
    const id = was.draftId;
    const under = underway(owner, id);
    if (under) {
      await under.catch(() => undefined);
      return;
    }
    startAfresh(owner, id);
    const run = busyWhile(
      id,
      track(owner, id, sendKept(api, owner, id, alive)),
    );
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
  }, [alive, api, busyWhile, owner, unsent]);

  const reload = useCallback(async () => {
    const was = unsent;
    if (!was?.changed) return;
    const kept = readStored(owner, was.draftId);
    // Not read since the refusal: what this tab last saved stands for the latest.
    if (kept)
      keepUnsaved(holdOf(owner), was.draftId, kept, was.latest ?? kept.saved);
    removeStored(owner, was.draftId);
    setUnsent((u) => (u === was ? null : u));
  }, [owner, unsent]);

  const story = useCallback(
    async (from: ShareApi, id: string) => {
      const hold = holdOf(owner);
      const under = underway(owner, id);
      if (under) await under.catch(() => undefined);
      const read = await from.story(id);
      // Put on the page: this tab knows the draft now (draft-known.ts), if they're still here.
      noteSaved(hold, id, read.version);
      return read;
    },
    [owner],
  );

  // Carried on from "Your drafts": the page saves its kept copy now, not the notice. Deleted from
  // another page of this tab: there is nothing left to send.
  const shown =
    unsent &&
    unsent.draftId !== state.current.draftId &&
    readKnown(owner, unsent.draftId)
      ? unsent
      : null;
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
