import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ApiUserUnavailable } from '@/lib/api-user';
import { holdOf, type ShareHold } from '@/lib/share-storage';
import { behind, idOf } from './draft-known';
import { isRefused, lastFailure } from './draft-retry';
import { pageSaves, underway } from './draft-sends';
import { canCreate } from './draft-save';
import { type Commit, dirty, readStored, type Stored } from './draft-storage';
import { mergePatch, normalise } from './share-api';
import type { SaveStatus } from './draft-types';

/**
 * The share page shown again (REQ-SAV-007, REQ-SAV-001). Next keeps a page the person moved away
 * from mounted but hidden (cacheComponents), and a page's resend may send its draft meanwhile.
 * Shown again while that send is under way, or after it created or saved the draft, the page
 * takes no edits and no saves (`catching`, shown as saving) until the send has ended, then opens
 * the draft afresh as a first visit does: its copy on this device, else the story as our server
 * has it. So the page never edits over a send it didn't start, and goes on from that send's
 * id, version and words. Words typed in this tab are only typed on the page, which never types
 * while it waits, so none are lost.
 */
export function useCatchUp({
  owner,
  state,
  alive,
  catching,
  conflict,
  commit,
  setStatus,
  load,
  flush,
  showFailure,
}: {
  owner: string;
  state: MutableRefObject<Stored>;
  alive: MutableRefObject<boolean>;
  /** Read at once by edits and saves (not on the next render). */
  catching: MutableRefObject<boolean>;
  /** Asked to reload (changed elsewhere): the page keeps asking while it waits. */
  conflict: MutableRefObject<boolean>;
  commit: Commit;
  setStatus: (status: SaveStatus) => void;
  load: (id: string) => Promise<boolean | null>;
  flush: () => Promise<boolean>;
  /** Shows a failed save as the page's own. */
  showFailure: (err: unknown) => void;
}) {
  const [catchingUp, setCatchingUp] = useState(false);
  /** Steps on each time the page is shown: a catch-up for an earlier showing stops. */
  const shown = useRef(0);
  /** The latest catch-up, until it is over. */
  const running = useRef<Promise<void>>(Promise.resolve());

  /**
   * Opens the draft afresh, as a first visit does. The page's unsaved words are the newest (the
   * page is the only place words are typed): they stay on it and, if the server lacks them, are
   * sent.
   */
  const reopen = useCallback(
    async (hold: ShareHold) => {
      const s = state.current;
      const typed = dirty(s) ? s.local : null;
      const id = idOf(owner, s);
      const keepTyped = () => {
        const now = state.current;
        // Only on this draft: the page may have moved on meanwhile (a new story started).
        const same =
          now.draftId === id && (id !== null || now.createKey === s.createKey);
        if (
          same &&
          typed &&
          Object.keys(mergePatch(typed, normalise(now.local))).length
        )
          commit({ ...now, local: typed }, hold);
      };
      if (id === null) {
        // Still not created: its own copy on this device, if any (the same create key).
        const kept = readStored(owner, null);
        if (kept && kept.createKey === s.createKey) commit(kept, hold);
        keepTyped();
        const now = state.current;
        setStatus(canCreate(now.local, now.format) ? 'unsaved' : 'idle');
        return;
      }
      try {
        await load(id);
        keepTyped();
      } catch (err) {
        // Not read (offline): its copy on this device, if any; else what the page holds.
        const kept = readStored(owner, id);
        if (kept) commit(kept, hold);
        keepTyped();
        setStatus(err instanceof ApiUserUnavailable ? 'offline' : 'error');
      }
    },
    [commit, load, owner, setStatus, state],
  );

  // The latest of these, for the work below, which outlives the render that started it.
  const latest = useRef({ reopen, flush, setStatus, showFailure });
  latest.current = { reopen, flush, setStatus, showFailure };

  /** No edits or saves until `under` has ended and the draft is opened afresh. */
  const catchUp = useCallback(
    (under: Promise<unknown> | undefined) => {
      const showing = shown.current;
      // What its writes carry: taken now, so none goes for someone signed out while it waits.
      const hold = holdOf(owner);
      catching.current = true;
      setCatchingUp(true);
      // Asked to reload: that stays, with Reload (nothing is saved until then).
      if (!conflict.current) latest.current.setStatus('saving');
      running.current = (async () => {
        await under?.then(
          () => undefined,
          () => undefined,
        );
        if (!alive.current || shown.current !== showing) return;
        await latest.current.reopen(hold);
        if (!alive.current || shown.current !== showing) return;
        catching.current = false;
        setCatchingUp(false);
        if (conflict.current) return latest.current.setStatus('conflict');
        if (!dirty(state.current)) return;
        // The send waited for failed: it was one of the three tries, and the next has its own time
        // (REQ-SAV-009). Said here as the page's own.
        const id = idOf(owner, state.current);
        const failed = isRefused(owner, id)
          ? undefined
          : lastFailure(owner, id);
        if (failed !== undefined) latest.current.showFailure(failed);
        else void latest.current.flush();
      })();
    },
    [alive, catching, conflict, owner, state],
  );

  /** The send of this draft under way that the page didn't start, if any. */
  const othersSend = useCallback(() => {
    const under = underway(owner, idOf(owner, state.current));
    return under && !pageSaves.has(under) ? under : undefined;
  }, [owner, state]);

  // Each time the page is shown (Next shows it again; never as callbacks change).
  useEffect(() => {
    shown.current++;
    const under = underway(owner, idOf(owner, state.current));
    if (under || behind(owner, state.current)) return catchUp(under);
    catching.current = false;
    setCatchingUp(false);
  }, []);

  /**
   * Asked before each edit and save: true while they wait. Shown when a send by another part of
   * the page was already under way too (the page shown before it began), the page waits for it.
   */
  const waiting = useCallback(() => {
    if (catching.current) return true;
    const under = othersSend();
    if (!under) return false;
    catchUp(under);
    return true;
  }, [catchUp, catching, othersSend]);

  /** The end of what the page waits for, the draft opened afresh; null when it waits for nothing. */
  const ended = useCallback(
    () => (waiting() ? running.current : null),
    [waiting],
  );

  return { catchingUp, waiting, ended };
}
