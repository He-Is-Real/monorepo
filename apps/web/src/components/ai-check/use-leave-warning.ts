'use client';

import { useEffect } from 'react';

/** A press that opens a link in this tab, not in a new one. */
const isPlain = (e: MouseEvent) =>
  e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

/** Whether a click follows a link to another page in this tab. */
function leaves(e: MouseEvent): boolean {
  if (e.defaultPrevented || !isPlain(e)) return false;
  const a = (e.target as Element | null)?.closest?.('a[href]');
  // A station on the map is an SVG link: it loads a page, so the browser asks.
  if (!(a instanceof HTMLAnchorElement)) return false;
  const inTab = !a.target || a.target === '_self';
  return (
    inTab &&
    !a.hasAttribute('download') &&
    a.protocol.startsWith('http') &&
    (a.origin !== location.origin || a.pathname !== location.pathname)
  );
}

/**
 * While `question` is given, asks before the page is left: the browser's own "Leave site?" when it
 * unloads, and `question` when a link (the Admin menu, the header) changes the page without that.
 * Next's App Router can't hold the browser's Back button, so that alone leaves without asking.
 */
export function useLeaveWarning(question: string | null) {
  useEffect(() => {
    if (!question) return;
    // Said yes to a link that loads a page: the browser doesn't ask again.
    let leaving = false;
    const unload = (e: BeforeUnloadEvent) => {
      if (!leaving) e.preventDefault();
      leaving = false;
    };
    // Before the link's own handler, which would start the move.
    const click = (e: MouseEvent) => {
      leaving = false;
      if (!leaves(e)) return;
      leaving = window.confirm(question);
      if (leaving) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
    };
  }, [question]);
}
