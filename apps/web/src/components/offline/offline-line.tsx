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

/**
 * "You're offline." at the bottom of every page while the browser says so, gone when it says it
 * is back. Nothing else on the page changes: buttons stay as they are. No reference: nothing
 * failed on our side. The live region is always in the page, so screen readers hear the words
 * arrive; the root layout places it above the restart notice.
 */
export function OfflineLine() {
  const offline = useOffline();
  return (
    <div role="status" data-offline-line="">
      {offline && (
        // The notice on the card colour, so the page doesn't show through it.
        <div className="pointer-events-auto mx-auto w-full max-w-[32rem] rounded-xl bg-card shadow-2xl">
          <Notice kind="info" as="p">
            You’re offline.
          </Notice>
        </div>
      )}
    </div>
  );
}
