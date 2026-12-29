import { useEffect, useEffectEvent } from 'react';

/** Tailwind's `sm`: from here the header is the wide one, with its own account menu. */
const WIDE = '(min-width: 40rem)';

export const isWide = () => window.matchMedia(WIDE).matches;

/**
 * Runs `close` when the window crosses the width where the phone header becomes the wide one, while
 * `open`: each has its own menu, so the one open is hidden and must not be found open later.
 */
export function useWidthChange(open: boolean, close: () => void): void {
  const onChange = useEffectEvent(close);
  useEffect(() => {
    if (!open) return;
    const query = window.matchMedia(WIDE);
    const listener = () => onChange();
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, [open]);
}
