'use client';

import { Popover } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';
import {
  PopoverPanel,
  RatingBar,
  RatingScore,
  ScrollBox,
  Text,
} from '@heisreal/web-ui';
import type { AreaScore } from './ai-check-api';

/** Long enough to move the pointer from a row, over the gap, into its panel. */
const LEAVE_MS = 200;

/** From a panel that is about to close, back to its row: the focus is never lost with it. */
function focusRowOfPanel() {
  document.activeElement
    ?.closest('[data-ai-guidance]')
    ?.closest('[data-ai-area]')
    ?.querySelector('button')
    ?.focus();
}

/**
 * One rating's areas, each a row with its bar and score. Pointing at a row, tabbing to it or tapping
 * it shows what that rating's configuration asked the AI about the area; the panel stays while the
 * pointer or the focus is in it, and Escape closes it (WCAG 1.4.13). Screen readers get the same
 * words as the row's description, whether or not the panel is open.
 */
export function AreaRatings({
  areas,
  configVersion,
}: {
  areas: AreaScore[];
  configVersion: number;
}) {
  // The row pointed at since the last Tab wins; the row with the focus has its panel back after.
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const open = pointed ?? focused;
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);

  const point = (key: string) => {
    clearTimeout(leaving.current);
    // Another area's panel, being read, closes for this one.
    if (open !== key) focusRowOfPanel();
    setPointed(key);
  };
  const leave = () => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => setPointed(null), LEAVE_MS);
  };
  // Another row may have opened meanwhile: only this one's panel closes.
  const unless = (key: string) => (now: string | null) =>
    now === key ? null : now;

  return (
    <ul
      aria-label="Rating per area"
      className="divide-y divide-border"
      data-ai-areas=""
    >
      {areas.map((area) => (
        <AreaRow
          key={area.key}
          area={area}
          asked={`Configuration v${configVersion} asked:`}
          open={open === area.key}
          onPoint={() => point(area.key)}
          onPointEnd={leave}
          onTab={() => {
            // Tabbing on, whatever row the pointer was left on.
            setPointed(null);
            setFocused(area.key);
          }}
          onEnter={() => setFocused(area.key)}
          onLeave={() => setFocused(unless(area.key))}
          onClose={() => {
            setPointed(unless(area.key));
            setFocused(unless(area.key));
          }}
          // Neither the row pointed at nor the one with the focus keeps its panel.
          onEscape={() => {
            focusRowOfPanel();
            setPointed(null);
            setFocused(null);
          }}
        />
      ))}
    </ul>
  );
}

/**
 * An area's row and its panel, which is drawn inside the same list item: Tab goes from the row to
 * the guidance, where the arrow keys scroll it, then on to the next row.
 */
function AreaRow({
  area,
  asked,
  open,
  onPoint,
  onPointEnd,
  onTab,
  onEnter,
  onLeave,
  onClose,
  onEscape,
}: {
  area: AreaScore;
  /** Which configuration asked for it, before the guidance. */
  asked: string;
  open: boolean;
  /** The pointer comes to the row or its panel, and leaves it. */
  onPoint: () => void;
  onPointEnd: () => void;
  /** The keyboard comes to the row. */
  onTab: () => void;
  /** The row is pressed, or the focus comes into its panel; then the focus leaves both. */
  onEnter: () => void;
  onLeave: () => void;
  onClose: () => void;
  onEscape: () => void;
}) {
  const described = useId();
  const [item, setItem] = useState<HTMLLIElement | null>(null);
  return (
    <li
      ref={setItem}
      data-ai-area=""
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onLeave();
      }}
    >
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <Popover.Anchor asChild>
          <button
            type="button"
            aria-describedby={described}
            className="group/rating grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md py-1 text-left hover:bg-surface hover:shadow-[0_0_0_0.375rem_var(--surface)] sm:grid-cols-[11rem_minmax(0,1fr)_2.5rem]"
            // A tap isn't a hover: it opens the panel by its click.
            onPointerEnter={(e) => {
              if (e.pointerType !== 'touch') onPoint();
            }}
            onPointerLeave={onPointEnd}
            onFocus={(e) => {
              if (e.currentTarget.matches(':focus-visible')) onTab();
            }}
            onClick={onEnter}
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
          container={item}
          // Not the dialog Radix makes of it: the guidance in it has the name.
          role="group"
          align="start"
          className="flex w-72 flex-col px-4 py-3"
          onPointerEnter={onPoint}
          onPointerLeave={onPointEnd}
          onFocus={onEnter}
          onEscapeKeyDown={onEscape}
          // Opening it leaves the focus on the row, and a press on the row isn't one outside its panel.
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
          <ScrollBox
            label={`Guidance for ${area.title}`}
            className="mt-1.5 min-h-0 rounded-none border-0 p-0 sm:p-0"
            // Radix keeps Tab inside its panel; here it goes on to the next row.
            onKeyDown={(e) => {
              if (e.key === 'Tab') e.stopPropagation();
            }}
          >
            <Text size="small" className="whitespace-pre-line">
              {area.guidance}
            </Text>
          </ScrollBox>
        </PopoverPanel>
      </Popover.Root>
    </li>
  );
}
