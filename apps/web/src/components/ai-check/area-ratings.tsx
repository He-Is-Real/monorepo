'use client';

import { Popover } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';
import { PopoverPanel, RatingBar, RatingScore, Text } from '@heisreal/web-ui';
import type { AreaScore } from './ai-check-api';

/** Long enough to move the pointer from a row, over the gap, into its panel. */
const LEAVE_MS = 200;

/**
 * One rating's areas, each a row with its bar and score. Pointing at a row, tabbing to it or tapping
 * it shows what that rating's configuration asked the AI about the area; the panel stays while the
 * pointer is in it, and Escape closes it (WCAG 1.4.13). The focus stays on the row, so the panel
 * never scrolls inside: the arrow keys scroll the page, and a long panel with it. Screen readers get
 * the same words as the row's description, whether or not the panel is open.
 */
export function AreaRatings({
  areas,
  configVersion,
}: {
  areas: AreaScore[];
  configVersion: number;
}) {
  const id = useId();
  // The row pointed at since the last Tab wins; the row with the focus has its panel back after.
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const open = pointed ?? focused;
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);

  const enter = (key: string) => {
    clearTimeout(leaving.current);
    setPointed(key);
  };
  const leave = () => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => setPointed(null), LEAVE_MS);
  };
  // Another row may have opened meanwhile: only this one's panel closes.
  const unless = (key: string) => (now: string | null) =>
    now === key ? null : now;
  const close = (key: string) => {
    setPointed(unless(key));
    setFocused(unless(key));
  };
  const asked = `Configuration v${configVersion} asked:`;

  return (
    <ul
      aria-label="Rating per area"
      className="divide-y divide-border"
      data-ai-areas=""
    >
      {areas.map((area, i) => {
        const described = `${id}-${i}`;
        return (
          <li key={area.key} data-ai-area="">
            <Popover.Root
              open={open === area.key}
              onOpenChange={(next) => {
                if (!next) close(area.key);
              }}
            >
              <Popover.Anchor asChild>
                <button
                  type="button"
                  aria-describedby={described}
                  className="group/rating grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md py-1 text-left hover:bg-surface hover:shadow-[0_0_0_0.375rem_var(--surface)] sm:grid-cols-[11rem_minmax(0,1fr)_2.5rem]"
                  // A tap isn't a hover: it opens the panel by its click.
                  onPointerEnter={(e) => {
                    if (e.pointerType !== 'touch') enter(area.key);
                  }}
                  onPointerLeave={leave}
                  onFocus={(e) => {
                    if (!e.currentTarget.matches(':focus-visible')) return;
                    // Tabbing on, whatever row the pointer was left on.
                    setPointed(null);
                    setFocused(area.key);
                  }}
                  onBlur={() => setFocused(unless(area.key))}
                  onClick={() => setFocused(area.key)}
                >
                  <span className="min-w-0 decoration-dotted underline-offset-4 group-hover/rating:underline group-focus-visible/rating:underline">
                    {area.title}
                  </span>{' '}
                  <RatingBar
                    rating={area.score}
                    className="order-last col-span-2 sm:order-none sm:col-span-1"
                  />
                  <RatingScore rating={area.score} />
                </button>
              </Popover.Anchor>
              <span id={described} hidden>
                {asked} {area.guidance}
              </span>
              <PopoverPanel
                // The row's description already says it.
                aria-hidden="true"
                align="start"
                grows
                className="w-72 px-4 py-3"
                onPointerEnter={() => enter(area.key)}
                onPointerLeave={leave}
                // Neither the row pointed at nor the one with the focus keeps its panel.
                onEscapeKeyDown={() => {
                  setPointed(null);
                  setFocused(null);
                }}
                // The focus stays on the row, and a press on the row isn't one outside its panel.
                onOpenAutoFocus={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => e.preventDefault()}
                onInteractOutside={(e) => {
                  const row = document.activeElement;
                  if (
                    row?.getAttribute('aria-describedby') === described &&
                    row.contains(e.target as Node)
                  )
                    e.preventDefault();
                }}
                data-ai-guidance=""
              >
                <Text size="small" tone="quiet">
                  {asked}
                </Text>
                <Text
                  size="small"
                  className="mt-1.5 [overflow-wrap:anywhere] whitespace-pre-line"
                >
                  {area.guidance}
                </Text>
              </PopoverPanel>
            </Popover.Root>
          </li>
        );
      })}
    </ul>
  );
}
