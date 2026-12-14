'use client';

import { useEffect, useRef, useState } from 'react';

/** How far before the end of a list the next page starts loading: "near the end". */
const NEAR_END = '0px 0px 800px 0px';

/**
 * Everything above the screen. The end of the list is only ever above the screen by the page
 * below it (the footer, however tall text zoom makes it), so 100 000 px is far more than enough.
 */
const ABOVE = '100000px 0px -100% 0px';

/**
 * Loading more as the reader nears the end of a list (browse; Joel, 2026-10-31:
 * no page cap). Put `sentinel` on an empty element after the list: while `active`, `onNear`
 * runs when it comes within NEAR_END of the screen. The observer is made again whenever
 * `active` or `round` changes, and a new observer reports at once, so a list that still ends on
 * screen after a load (a short page, a tall screen) goes on loading without a scroll.
 *
 * A reader can also land past the end in one jump, never passing through NEAR_END: to the
 * footer landmark with a screen reader, a scroll position restored at the bottom, End on a
 * short screen. The end is then above the screen (on a small phone the footer is taller than
 * the screen). An observer reports only crossings, and that jump crosses nothing NEAR_END
 * watches, so a second observer watches ABOVE: the end arriving there runs `onNear` once.
 * Staying there does not, after a load either (`wasAbove` outlives each observer), so a reader
 * resting on the footer loads one page per arrival, as one scroll down does, not the whole list.
 *
 * `auto` is false where the browser has no IntersectionObserver: the list then shows its
 * "Show more" button instead. The caller keeps one request at a time and stops while a load
 * has failed (pass `active` false), so a failure waits for Try again rather than looping.
 *
 * An observer that still sees the end reports nothing new, so a sighting `onNear` ignores is
 * never repeated. `active` must therefore be false whenever `onNear` would ignore one (a page
 * on its way): the observer is then made again when that ends, and looks again.
 */
export function useNearEnd({
  active,
  round,
  onNear,
}: {
  active: boolean;
  /** Changes with each page loaded, e.g. the page count. */
  round: unknown;
  onNear: () => void;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const [auto, setAuto] = useState(true);
  const near = useRef(onNear);
  useEffect(() => {
    near.current = onNear;
  });
  // Whether the end was above the screen when last seen, across observers.
  const wasAbove = useRef(false);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setAuto(false);
      return;
    }
    const el = sentinel.current;
    if (!el || !active) return;
    // At most once per observer pair: both may see the end at the screen's top edge.
    let fired = false;
    const fire = () => {
      if (fired) return;
      fired = true;
      near.current();
    };
    const nearEnd = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) fire();
      },
      { rootMargin: NEAR_END },
    );
    const above = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const arrived = entry.isIntersecting && !wasAbove.current;
        wasAbove.current = entry.isIntersecting;
        if (arrived) fire();
      },
      { rootMargin: ABOVE },
    );
    nearEnd.observe(el);
    above.observe(el);
    return () => {
      nearEnd.disconnect();
      above.disconnect();
    };
  }, [active, round]);

  return { sentinel, auto };
}
