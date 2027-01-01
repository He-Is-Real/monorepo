import { useEffect, useEffectEvent } from 'react';

/**
 * Whether the header is the wide one, with its own account menu, not the phone's (site-header.tsx).
 * Read from the page, as it depends on the text's size as well as the window's width.
 */
export const isWide = () => {
  const phoneNav = document.querySelector('[data-mobile-nav]');
  return !!phoneNav && getComputedStyle(phoneNav).display === 'none';
};

/**
 * Runs `close` when the phone header becomes the wide one or back (the window's width or the text's
 * size changed), while `open`: each has its own menu, so the one open is hidden and must not be
 * found open later.
 */
export function useWidthChange(open: boolean, close: () => void): void {
  const onChange = useEffectEvent(close);
  useEffect(() => {
    const header = document
      .querySelector('[data-mobile-nav]')
      ?.closest('header');
    if (!open || !header) return;
    const was = isWide();
    const watch = new ResizeObserver(() => {
      if (isWide() !== was) onChange();
    });
    watch.observe(header);
    return () => watch.disconnect();
  }, [open]);
}
