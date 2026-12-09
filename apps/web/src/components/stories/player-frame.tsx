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
  useLayoutEffect(() => {
    setShown(true);
    return () => {
      // `location.replace`, not `src`: changing a loaded frame's src adds an entry to the tab's
      // history, and Back would step the frame back to its player instead of leaving the page.
      frame.current?.contentWindow?.location.replace('about:blank');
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
  return shown ? <iframe {...props} ref={setRef} /> : null;
}
