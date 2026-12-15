'use client';

import { OVER_CAMERA_FRAME } from '@heisreal/web-ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * The fixed area at the bottom of the screen, so nothing on the page moves, in two layers. The
 * lower boxes (`children`: the offline line, then the restart notice) sit over everything, the
 * phone's full-screen recorder included. The `offer` (the hearts offer) sits just above them but
 * one layer down, under the recorder (z-50, earlier in the page), so it never covers the
 * recorder's buttons (Codex, #451 round 2). While the recorder fills the screen the page outside it
 * is inert (keyboard and screen readers stay in it): the offer too, but not the lower layer, which
 * shows over the recorder, so its notices are still read out and the restart notice's Copy still
 * takes presses. Neither layer takes presses; only the boxes that ask for them do. Each shown box brings its own 8 px top gap.
 *
 * Page-level styling (styling order step 4): there is no library piece for a fixed bottom area.
 */
export function BottomArea({
  offer,
  children,
}: {
  offer: ReactNode;
  children: ReactNode;
}) {
  const lower = useRef<HTMLDivElement>(null);
  // The lower layer's height, so the offer sits right above its boxes.
  const [lift, setLift] = useState<number | null>(null);
  useEffect(() => {
    const el = lower.current;
    if (!el) return;
    // The root layout is outside the pages' error boundary, so a browser whose ResizeObserver is
    // missing or fails must not take every page down: the offer keeps its own bottom spacing
    // instead, as before the offline line.
    let watch: ResizeObserver;
    try {
      watch = new ResizeObserver(() => setLift(el.offsetHeight));
    } catch {
      return;
    }
    setLift(el.offsetHeight);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <div
        className={`pointer-events-none fixed inset-x-0 z-40 px-4 ${lift === null ? 'bottom-0 pb-[max(1rem,env(safe-area-inset-bottom))]' : ''}`}
        style={lift === null ? undefined : { bottom: lift }}
      >
        {offer}
      </div>
      <div
        ref={lower}
        {...{ [OVER_CAMERA_FRAME]: '' }}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        {children}
      </div>
    </>
  );
}
