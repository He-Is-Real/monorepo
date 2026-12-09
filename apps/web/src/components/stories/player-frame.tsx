'use client';

import {
  type ComponentProps,
  type Ref,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/**
 * Every Bunny player on the site (a story's, a card's, the site's own videos) is this frame.
 *
 * Next keeps the last few pages mounted but hidden (`cacheComponents`: a hidden React
 * `<Activity>`), so Back is instant. Hiding a page runs its effects' cleanups but keeps its DOM, and
 * an iframe in a hidden page keeps playing, out of sight, with no way to stop it. So when its page
 * is hidden the frame unloads at once (`about:blank`), then leaves the page: while it is there,
 * Back would put the player it showed back into it (the tab's history remembers each frame's page).
 * When the page is shown again a new frame loads the player, unstarted (a card's player, which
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
  useLayoutEffect(() => {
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
      unloaded.current = true;
      setShown(false);
    };
  }, []);
  const setRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      frame.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) ref.current = el;
    },
    [ref],
  );
  return shown ? <iframe key={generation} {...props} ref={setRef} /> : null;
}
