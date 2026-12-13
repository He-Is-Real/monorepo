'use client';

import {
  type ComponentProps,
  createContext,
  type Ref,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { reportPlayer } from '@/lib/error-reports';

/**
 * How long a blanked frame may stay in its hidden page before it is reported (CPF2 A, Joel
 * 2026-12-12). It usually leaves in tens of milliseconds; a slow phone takes a few hundred.
 */
const LINGER_MS = 1_000;

/**
 * Watches a frame its page just blanked, until it leaves. Reports it once if it is still in the
 * page after `LINGER_MS` (`player_lingered`), and once if it loads something other than the blank
 * page after the blank page (`player_restored`: Back put its player back; another site's page
 * can't be read, which is itself the sign). Both can be sent for one frame. Returns the stop.
 */
function watchBlankedFrame(el: HTMLIFrameElement): () => void {
  let blank = false;
  const onLoad = () => {
    let href: string | undefined;
    try {
      href = el.contentWindow?.location.href;
    } catch {
      href = undefined; // another site's page: a player
    }
    if (href === 'about:blank') blank = true;
    // Before the blank page, a load is the player's own, finishing as the page was hidden.
    else if (blank) {
      el.removeEventListener('load', onLoad);
      reportPlayer('player_restored');
    }
  };
  el.addEventListener('load', onLoad);
  const timer = setTimeout(() => {
    if (el.isConnected) reportPlayer('player_lingered');
    // Gone: nothing left to watch. Still there: it may yet load a player again.
    else el.removeEventListener('load', onLoad);
  }, LINGER_MS);
  return () => {
    clearTimeout(timer);
    el.removeEventListener('load', onLoad);
  };
}

/**
 * Told of the player's frame each time it changes: the new frame after its page is shown again
 * (a new `generation`), and null when it leaves (page hidden, unmount). The story page's
 * transcript (transcript.tsx) provides it, to talk to the player.
 */
export const PlayerFrameListener = createContext<
  ((frame: HTMLIFrameElement | null) => void) | null
>(null);

/**
 * Every Bunny player on the site (a story's, a card's, the site's own videos) is this frame.
 *
 * Next keeps the last few pages mounted but hidden (`cacheComponents`: a hidden React
 * `<Activity>`), so Back is instant. Hiding a page runs its effects' cleanups but keeps its DOM, and
 * an iframe in a hidden page keeps playing, out of sight, with no way to stop it. So when its page
 * is hidden the frame unloads at once (`about:blank`), then leaves the page: while it is there,
 * Back would put the player it showed back into it (the tab's history remembers each frame's page).
 * React takes it out in a later, low-priority render: tens of milliseconds, a few hundred on a
 * slow phone. A frame still there after 1 s, or one that loads a player again, is reported to our
 * logs (CPF1 A to CPF3 A, Joel 2026-12-11 and 12), once each; the watch ends when the page is
 * shown again, or 1 s after the frame left. When the page is shown again a new frame loads the player, unstarted (a card's player, which
 * autoplays, is gone by then: the card shows its play button). Any other playing media
 * (`<video>`, `<audio>`) needs the same.
 */
export function PlayerFrame({
  ref,
  ...props
}: Omit<ComponentProps<'iframe'>, 'src' | 'ref'> & {
  src: string;
  ref?: Ref<HTMLIFrameElement>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [shown, setShown] = useState(true);
  // A new frame each time the page is shown again after a cleanup unloaded the old one. Also in
  // development, where Strict Mode runs every cleanup and setup a second time on mount: the
  // cleanup unloads the new frame, and without a new one the player stays blank.
  const [generation, setGeneration] = useState(0);
  const unloaded = useRef(false);
  const stopWatching = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    stopWatching.current?.();
    stopWatching.current = null;
    if (unloaded.current) {
      unloaded.current = false;
      setGeneration((g) => g + 1);
    }
    setShown(true);
    return () => {
      // The frame now, not one read at setup: after a reveal it is a new frame (its key).
      const el = frame.current;
      // `location.replace`, not `src`: changing a loaded frame's src adds an entry to the tab's
      // history, and Back would step the frame back to its player instead of leaving the page.
      el?.contentWindow?.location.replace('about:blank');
      // A real unmount runs this too; that frame is gone at the check, so it says nothing.
      if (el) stopWatching.current = watchBlankedFrame(el);
      unloaded.current = true;
      setShown(false);
    };
  }, []);
  const listener = useContext(PlayerFrameListener);
  const setRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      frame.current = el;
      listener?.(el);
      if (typeof ref === 'function') ref(el);
      else if (ref) ref.current = el;
    },
    [ref, listener],
  );
  return shown ? <iframe key={generation} {...props} ref={setRef} /> : null;
}
