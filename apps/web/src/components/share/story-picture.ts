import { useCallback, useEffect, useRef, useState } from 'react';
import type { PictureState } from './image-panel';
import type { MyStory, ShareApi, StoryPicture } from './share-api';

/**
 * The story as its last read says (another tab or device, or before a reload): its picture and
 * its file. A read answered at an older version than this tab knows is dropped and asked again:
 * it was answered before a change this tab made meanwhile (a new video that took the thumbnail
 * off, a picture added or removed), and showing it would undo that change on screen while the
 * story at the server keeps it.
 */
export function useEarlierPicture(
  calls: ShareApi,
  draftId: string | null,
  /** The draft's id and version as this tab knows them now. */
  current: () => { draftId: string | null; version: number | null },
  uploaded = false,
  /** The draft's Reload count: the latest version's picture is read again (REQ-SAV-001). */
  reloads = 0,
) {
  const [story, setStory] = useState<MyStory | null>(null);
  const known = useRef(current);
  known.current = current;
  useEffect(() => {
    if (!draftId) return;
    const id = draftId;
    let live = true;
    // A dropped read is asked again, so the picture is still shown when this tab's own saves
    // moved the version on while it was answered; a few tries, as each save moves it again.
    const read = async (tries: number): Promise<void> => {
      const s = await calls.story(id);
      if (!live) return;
      const now = known.current();
      if (now.draftId === id && now.version && s.version < now.version) {
        if (tries > 1) await read(tries - 1);
        return;
      }
      setStory(s);
    };
    read(3).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [calls, draftId, uploaded, reloads]);
  return story;
}

/**
 * A story's picture as its last read says: added once its file arrived (api-user checks the
 * storage when one story is read; `null` where it isn't checked, as submit allows), else not
 * finished. The rule Continue, the steps at the top and "Review and submit" all use.
 */
export function storedPicture(image: StoryPicture | null): PictureState {
  return !image ? 'none' : image.uploaded === false ? 'unfinished' : 'done';
}

/**
 * The upload step's picture: its state as the panel last said, kept in a ref so Continue reads it
 * again after each wait (a picture chosen meanwhile is uploading, Codex #211), and the problem
 * shown. Kept by the flow, not the step, so the steps at the top check it as Continue does.
 */
export function usePictureGate(noun: string) {
  const [problem, setProblem] = useState<string | null>(null);
  const state = useRef<PictureState>('none');
  // A problem about the picture is about the picture as it was: gone once it changes.
  const onState = useCallback((next: PictureState) => {
    if (next === state.current) return;
    state.current = next;
    setProblem(null);
  }, []);
  /** Forgets the picture (another story, or its panel left the page). */
  const reset = useCallback(() => {
    state.current = 'none';
    setProblem(null);
  }, []);
  /** The story's own picture, as read while the step's panel isn't on the page. */
  const stored = useCallback(
    (image: StoryPicture | null) => onState(storedPicture(image)),
    [onState],
  );
  /** Whether the picture still holds the step back, now (nothing shown). */
  const pending = () =>
    state.current === 'uploading' ||
    state.current === 'unfinished' ||
    state.current === 'cropping';
  /** Whether the picture holds the step back, saying why. */
  const blocked = () => {
    if (state.current === 'cropping') {
      // A thumbnail being cut is only on this device until it's used (thumbnail crop).
      setProblem('Use this thumbnail, or cancel it, before you go on.');
      return true;
    }
    if (state.current === 'uploading') {
      setProblem(
        `Your ${noun} is still uploading. Wait for it to finish, then continue.`,
      );
      return true;
    }
    if (state.current === 'unfinished') {
      setProblem(
        `Your ${noun} hasn’t been added yet. Try adding it again, or remove it, before you continue.`,
      );
      return true;
    }
    return false;
  };
  /**
   * Whether the step may move on: the picture is added (or there's none) and the draft flushed,
   * checked again after the wait (a picture chosen meanwhile is uploading).
   */
  const ready = async (flush: () => Promise<boolean>) => {
    if (blocked()) return false;
    setProblem(null);
    if (!(await flush())) return false;
    return !blocked();
  };
  /** Whether the picture is uploading now (leaving would stop it), saying so. */
  const uploading = () => {
    if (state.current !== 'uploading') return false;
    setProblem(
      `Your ${noun} is still uploading. Wait for it to finish, then save and exit.`,
    );
    return true;
  };
  return {
    problem,
    onState,
    reset,
    stored,
    pending,
    blocked,
    ready,
    uploading,
  };
}

export type PictureGate = ReturnType<typeof usePictureGate>;
