'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, Text, textLinkVariants } from '@heisreal/web-ui';

/** The tallest share of the screen the save bar may take with its list of changes shown. */
const BAR_SHARE = 0.38;

/** How many changes aren't saved, as the bar says it. */
export const notSavedYet = (changes: number) =>
  changes === 1 ? '1 change not saved yet' : `${changes} changes not saved yet`;

/**
 * The sticky save bar: what changed, with Undo and Save. When the list of changes
 * wouldn't fit comfortably (small or short screens, large text) it folds behind a "Show
 * changes" button; shown, it scrolls within what's left of the bar's share of the screen,
 * and it folds again when focus goes back to the page. The page keeps the focused box above
 * the bar (Codex reviews of #237). The bar moves with the page where the page ends, so the page
 * jumps rather than glides while it shows: a press on a moving Save is missed.
 */
export function SaveBar({
  changes,
  busy,
  stale,
  onUndo,
  saveRef,
  saveLabel = 'Save',
  note,
}: {
  changes: { field: string; text: string }[];
  /** Nothing can be pressed: it is being saved or, when `stale` too, loaded again. */
  busy: boolean;
  stale: boolean;
  onUndo: () => void;
  saveRef: React.Ref<HTMLButtonElement>;
  saveLabel?: string;
  /** A line under how many changes there are (the AI check's last test). */
  note?: React.ReactNode;
}) {
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  /** Whether the bar with its list shown (6 rem at most) fits in its share of the screen. */
  const [fits, setFits] = useState(true);
  /** The height left for the list within the bar's share of the screen, in px. */
  const [room, setRoom] = useState(0);
  const [open, setOpen] = useState(false);
  const shown = fits || open;

  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    root.style.scrollBehavior = 'auto';
    const measure = () => {
      const rem = parseFloat(getComputedStyle(root).fontSize);
      const cs = getComputedStyle(el);
      const padding =
        parseFloat(cs.paddingTop) +
        parseFloat(cs.paddingBottom) +
        parseFloat(cs.borderTopWidth);
      // The controls, and the 8 px gap above the list. innerHeight follows the dynamic
      // viewport (a phone's browser bars, the on-screen keyboard).
      const controls = (top.current?.offsetHeight ?? 0) + padding + 8;
      const left = window.innerHeight * BAR_SHARE - controls;
      setRoom(Math.floor(left));
      setFits(6 * rem <= left);
      // Scrolling (focus, scrollIntoView) keeps clear of the bar.
      root.style.scrollPaddingBottom = `${el.offsetHeight}px`;
      uncover();
    };
    /** The box being typed in stays visible above the bar as it appears, grows or moves. */
    const uncover = () => {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        !el.contains(active) &&
        active.getBoundingClientRect().bottom > el.getBoundingClientRect().top
      )
        active.scrollIntoView({ block: 'nearest' });
    };
    /** Focus back on the page folds the list away, so the bar doesn't cover the box. */
    const focusin = (event: FocusEvent) => {
      if (event.target instanceof Node && !el.contains(event.target))
        setOpen(false);
      uncover();
    };
    // Going to the box being typed in may have the page gliding already: stop there, and jump to it.
    window.scrollTo({ top: window.scrollY, behavior: 'instant' });
    measure();
    const typing = document.activeElement;
    if (typing && typing !== document.body)
      typing.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    document.addEventListener('focusin', focusin);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      document.removeEventListener('focusin', focusin);
      root.style.scrollPaddingBottom = '';
      root.style.scrollBehavior = '';
    };
  }, []);

  // Sizes in px where they don't hold text (padding, gaps, the 44 px targets), so large
  // text grows only the words and the bar stays small.
  const control = 'h-auto min-h-[44px] px-[12px] py-[4px]';
  return (
    <div
      ref={bar}
      role="region"
      aria-label="Unsaved changes"
      data-save-bar=""
      className="sticky bottom-0 z-20 border-t border-border bg-background/95 px-[12px] pt-[8px] pb-[max(8px,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-t-2xl sm:border-x sm:px-[16px]"
    >
      <div
        ref={top}
        className="flex flex-wrap items-center gap-x-[12px] gap-y-[4px]"
      >
        <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
          <Text size="small" tone="normal" weight="bold">
            {notSavedYet(changes.length)}
            {!fits && (
              <>
                {' '}
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={`${id}-changes`}
                  onClick={() => setOpen((o) => !o)}
                  className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-[4px] ${textLinkVariants()}`}
                >
                  {open ? 'Hide' : 'Show'}
                  <span className="sr-only">&nbsp;changes</span>
                </button>
              </>
            )}
          </Text>
          {note && (
            <Text as="div" size="small" tone="quiet">
              {note}
            </Text>
          )}
        </div>
        <div className="ml-auto flex flex-none gap-[8px]">
          <Button
            type="button"
            variant="outline"
            className={control}
            disabled={busy}
            onClick={onUndo}
          >
            Undo
          </Button>
          <Button
            ref={saveRef}
            type="submit"
            className={control}
            disabled={busy || stale}
          >
            {busy && !stale ? 'Saving…' : saveLabel}
          </Button>
        </div>
      </div>
      <Text
        as="ul"
        size="small"
        tone="quiet"
        id={`${id}-changes`}
        hidden={!shown}
        // Scrolls when long, so keyboard users can reach it too. At least a line, even on
        // the shortest screens with the largest text.
        tabIndex={0}
        aria-label="Changes not saved yet"
        style={{
          maxHeight: fits ? '6rem' : `max(${room}px, 1lh)`,
        }}
        className="mt-[8px] overflow-y-auto [overflow-wrap:anywhere] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {changes.map(({ field, text }) => (
          <li key={field}>{text}</li>
        ))}
      </Text>
    </div>
  );
}
