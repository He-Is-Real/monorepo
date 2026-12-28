import { type MutableRefObject, useCallback, useRef } from 'react';
import {
  type Commit,
  forgetSubmitted,
  removeRefusal,
  type Stored,
} from './draft-storage';
import { noteChanged } from './draft-retry';
import { unchangedSince } from './draft-save';
import type { DraftToken } from './draft-token';
import type { MyStory, ShareApi } from './share-api';
import type { SaveStatus, StaleOutcome } from './draft-types';

/** What the check after a `412` works on: the draft hook's state, latches and setters. */
export interface StaleContext {
  api: ShareApi | null;
  owner: string;
  state: MutableRefObject<Stored>;
  alive: MutableRefObject<boolean>;
  /** Latched when the story changed elsewhere: nothing is written until Reload. */
  conflict: MutableRefObject<boolean>;
  again: MutableRefObject<boolean>;
  timer: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  token: () => DraftToken;
  isCurrent: (token: DraftToken) => boolean;
  commit: Commit;
  setStatus: (status: SaveStatus) => void;
  /** Why the story couldn't be read (shown with the conflict), or null: it could. */
  showRead: (err: unknown) => void;
  /**
   * The read failed, told even once the draft is no longer open: a draft put away by "Share my …"
   * keeps why for its notice (draft-unsent.ts).
   */
  readFailed: (id: string, err: unknown) => void;
  /** Asks to reload. */
  stop: () => void;
}

/**
 * The one check every write of the story makes after a `412` (REQ-SAV-001, KC-24; use-draft.ts
 * `whenStale`). It belongs to the draft open when it starts (draft-token.ts): once another
 * draft or a new story is on the page, it answers `overtaken` and changes nothing there.
 */
export function useWhenStale(o: StaleContext) {
  const { api, owner, state, alive, conflict, again, timer } = o;
  const { token, isCurrent, commit, setStatus, showRead, readFailed, stop } = o;
  /**
   * The check under way, shared by every write of the same draft refused meanwhile; a check for
   * a draft no longer open is never joined (the hook's `replaced` drops it).
   */
  const checking = useRef<{
    token: DraftToken;
    run: Promise<StaleOutcome>;
  } | null>(null);
  /** The last check's read failed: the next check reads again (the latch stays meanwhile). */
  const unread = useRef(false);

  const whenStale = useCallback((): Promise<StaleOutcome> => {
    const under = checking.current;
    if (under && isCurrent(under.token)) return under.run;
    const mine = token();
    const id = mine.id;
    // Already asked to reload: only Reload ends that (or a read that failed, tried again).
    if (!api || !id || (conflict.current && !unread.current)) {
      if (!conflict.current) stop();
      return Promise.resolve('changed');
    }
    // Latched before the read, so no other write goes while it's under way, or if it fails; kept
    // with the draft too, for when it isn't open any more.
    conflict.current = true;
    noteChanged(mine.hold, id);
    again.current = false;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const run = (async (): Promise<StaleOutcome> => {
      let story: MyStory;
      try {
        story = await api.story(id);
      } catch (err) {
        readFailed(id, err);
        if (!isCurrent(mine)) return 'overtaken';
        unread.current = true;
        // Still asked to reload, with why the story couldn't be read.
        showRead(err);
        setStatus('conflict');
        return 'unreadable';
      }
      if (!alive.current) return 'unreadable';
      if (!isCurrent(mine)) {
        // Another draft is open (Codex #438 round 3): this answer is only that draft's. Submitted
        // meanwhile: its copy here goes. Otherwise its copy stays, and carrying it on checks again.
        if (story.status !== 'editing') forgetSubmitted(owner, id);
        return 'overtaken';
      }
      unread.current = false;
      showRead(null);
      if (story.status !== 'editing') {
        forgetSubmitted(owner, id);
        setStatus('submitted');
        return 'submitted';
      }
      const s = state.current;
      if (unchangedSince(story, s.saved, s.picture)) {
        // Only something else moved it on (e.g. a video finishing processing): carry on.
        conflict.current = false;
        removeRefusal(owner, id);
        commit({ ...s, version: story.version }, mine.hold);
        return 'same';
      }
      setStatus('conflict');
      return 'changed';
    })();
    const entry = { token: mine, run };
    checking.current = entry;
    void run.finally(() => {
      if (checking.current === entry) checking.current = null;
    });
    return run;
  }, [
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
    readFailed,
    stop,
  ]);

  return { whenStale, checking, unread };
}
