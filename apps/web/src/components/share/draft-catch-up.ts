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
import { pageSaves, underway } from './draft-sends';
import { canCreate } from './draft-save';
import { type Commit, dirty, readStored, type Stored } from './draft-storage';
import { mergePatch, normalise } from './share-api';
import type { SaveStatus } from './use-draft';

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
  unwritten,
  commit,
  setStatus,
  load,
  flush,
}: {
  owner: string;
  state: MutableRefObject<Stored>;
  alive: MutableRefObject<boolean>;
  /** Read at once by edits and saves (not on the next render). */
  catching: MutableRefObject<boolean>;
  /** Asked to reload (changed elsewhere): the page keeps asking while it waits. */
  conflict: MutableRefObject<boolean>;
  /** The page's last write to its copy on this device was refused. */
  unwritten: MutableRefObject<boolean>;
  commit: Commit;
  setStatus: (status: SaveStatus) => void;
  load: (id: string) => Promise<boolean | null>;
  flush: () => Promise<boolean>;
}) {
  const [catchingUp, setCatchingUp] = useState(false);
  /** Steps on each time the page is shown: a catch-up for an earlier showing stops. */
  const shown = useRef(0);

  /**
   * Opens the draft afresh, as a first visit does. Words only the page has are the newest (the
   * page is the only place words are typed): unsaved ones, and any its copy on this device lacks
   * because storage refused the last write or the forgetting of an older copy, even words changed
   * back to what was saved. They stay on the page and, if the server lacks them, are sent.
   */
  const reopen = useCallback(
    async (hold: ShareHold) => {
      const s = state.current;
      const typed = dirty(s) || unwritten.current ? s.local : null;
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
    [commit, load, owner, setStatus, state, unwritten],
  );

  // The latest of these, for the work below, which outlives the render that started it.
  const latest = useRef({ reopen, flush, setStatus });
  latest.current = { reopen, flush, setStatus };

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
      void (async () => {
        await under?.then(
          () => undefined,
          () => undefined,
        );
        if (!alive.current || shown.current !== showing) return;
        await latest.current.reopen(hold);
        if (!alive.current || shown.current !== showing) return;
        catching.current = false;
        setCatchingUp(false);
        if (conflict.current) latest.current.setStatus('conflict');
        else if (dirty(state.current)) void latest.current.flush();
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

  return { catchingUp, waiting };
}
