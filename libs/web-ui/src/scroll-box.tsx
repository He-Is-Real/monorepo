import * as React from 'react';
import { cn } from './cn';

/**
 * A long text or list kept to a box of limited height that scrolls inside itself (Joel, 9 December 2026,
 * CL7: "when the consent text is expanded is the size still limited and scrollable. i dont want
 * to turn the page into a long page"): at most half the screen's height, on the card colour with
 * a fine edge. It is a `<section>` named by `label` ("The terms of use, version 3") that Tab
 * reaches, so the arrow keys and Page Up/Down scroll it; its focus is the site's one outline.
 * Its padding is in px, not rem, so text at 200% doesn't double it and squeeze the lines (as
 * `Checkbox` and `Switch` do): 12 px on phones, 20 by 16 px from `sm`.
 * Pass layout classes only.
 */
function ScrollBox({
  label,
  className,
  ...props
}: Omit<React.ComponentProps<'section'>, 'aria-label' | 'tabIndex'> & {
  /** What the box holds, for screen readers. */
  label: string;
}) {
  return (
    <section
      data-slot="scroll-box"
      aria-label={label}
      tabIndex={0}
      className={cn(
        'max-h-[50svh] overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-[12px] [overflow-wrap:anywhere] sm:px-[20px] sm:py-[16px]',
        className,
      )}
      {...props}
    />
  );
}

export { ScrollBox };
