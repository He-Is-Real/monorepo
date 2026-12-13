'use client';

import { useSyncExternalStore } from 'react';
import { Notice } from '@heisreal/web-ui';

// The browser's own word on whether it is online (REQ-ERR-046): `navigator.onLine` when the page
// loads, then its `online` and `offline` events. Browsers sometimes say online when they aren't;
// a call that then gets no answer still says so itself (REQ-ERR-005).
const subscribe = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};

/** Whether the browser says it is offline; never on the server, which can't know. */
export function useOffline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !navigator.onLine,
    () => false,
  );
}

/** The line itself: the notice on the card colour, so the page doesn't show through it. */
function OfflineBox() {
  return (
    <div className="mx-auto mt-2 w-full max-w-[32rem] rounded-xl bg-card shadow-2xl">
      <Notice kind="info" as="p">
        You’re offline.
      </Notice>
    </div>
  );
}

/**
 * "You're offline." at the bottom of every page while the browser says so, gone when it says it
 * is back. Nothing else on the page changes: buttons stay as they are. No reference: nothing
 * failed on our side. The live region is always in the page, so screen readers hear the words
 * arrive; the root layout places it in the fixed bottom area. Presses go through it to the page
 * (the area takes no presses), so it never takes a press meant for what is under it.
 */
export function OfflineLine() {
  const offline = useOffline();
  return (
    <div role="status" data-offline-line="">
      {offline && <OfflineBox />}
    </div>
  );
}

/**
 * Room at the end of the page, as tall as the offline line and its gap to the screen's bottom,
 * while the line shows: scrolled to the end, the footer's links sit above the line, not under it.
 * An invisible copy of the line, so the room always matches it.
 */
export function OfflineRoom() {
  const offline = useOffline();
  if (!offline) return null;
  return (
    <div
      aria-hidden="true"
      data-offline-room=""
      className="invisible px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
    >
      <OfflineBox />
    </div>
  );
}
