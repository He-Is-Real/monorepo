'use client';

import { type ComponentProps, type Ref, useLayoutEffect, useRef } from 'react';

/**
 * Every Bunny player on the site (a story's, a card's, the site's own videos) is this frame.
 *
 * Next keeps the last few pages mounted but hidden (`cacheComponents`: a hidden React
 * `<Activity>`), so Back is instant. Hiding a page runs its effects' cleanups but keeps its DOM, and
 * an iframe in a hidden page keeps playing, out of sight, with no way to stop it. So the frame
 * unloads itself (`about:blank`) when its page is hidden, and loads its player again, unstarted,
 * when it is shown. Any other playing media (`<video>`, `<audio>`) needs the same.
 */
export function PlayerFrame({
  src,
  ref,
  ...props
}: Omit<ComponentProps<'iframe'>, 'src' | 'ref'> & {
  src: string;
  ref?: Ref<HTMLIFrameElement>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const unloaded = useRef(false);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    // `location.replace`, not `el.src = …`: changing a loaded frame's src adds an entry to the
    // tab's history, and Back would then step the hidden frame back to its player (playing again)
    // instead of leaving the page.
    const load = (url: string) => {
      if (el.contentWindow) el.contentWindow.location.replace(url);
      else el.src = url;
    };
    if (unloaded.current) {
      unloaded.current = false;
      load(src);
    }
    return () => {
      unloaded.current = true;
      load('about:blank');
    };
  }, [src]);
  return (
    <iframe
      {...props}
      src={src}
      ref={(el) => {
        frame.current = el;
        if (typeof ref === 'function') ref(el);
        else if (ref) ref.current = el;
      }}
    />
  );
}
