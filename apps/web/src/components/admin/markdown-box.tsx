'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  cn,
  Disclosure,
  FieldLabel,
  proseClasses,
  Textarea,
  textVariants,
} from '@heisreal/web-ui';

/** The marks the text box understands: what lib/markdown.ts renders. */
const CHEAT_SHEET: [string, string][] = [
  ['## Heading', 'A section heading (### for a smaller one)'],
  ['**bold**', 'Bold words'],
  ['`code`', 'A name or value, in code style'],
  ['- item', 'A bulleted list (1. for a numbered one)'],
  ['[words](https://…)', 'A link (https:, mailto: or a page on this site)'],
  ['> note', 'A highlighted note'],
  [
    '| A | B |\n| --- | --- |\n| 1 | 2 |',
    'A table: a header row, a line of dashes, then rows',
  ],
];

/** From this width (tablets and up) the text box is as tall as its text (Joel, 2026-11-17). */
const FULL_HEIGHT = '(min-width: 768px)';

/**
 * Tablets and desktops: makes the text box as tall as its whole text, so it never scrolls inside
 * (the page does), at least its 20 rows. Phones keep the 20 rows and scroll inside. Measures
 * scrollHeight (not CSS field-sizing, which Safari lacks) on every change of the text, of the
 * box's width (resize, rotation) and of the screen band, keeping the page where it was.
 */
function useFullHeight(
  box: React.RefObject<HTMLTextAreaElement | null>,
  text: string,
) {
  const fit = useCallback(() => {
    const el = box.current;
    if (!el) return;
    if (!window.matchMedia(FULL_HEIGHT).matches) {
      el.style.height = '';
      return;
    }
    const { scrollX, scrollY } = window;
    // Measuring shrinks the box to its 20 rows for a moment; holding its column at its current
    // height keeps the page from shortening meanwhile, which would clamp the page's scroll.
    const column = el.parentElement;
    if (column) column.style.minHeight = `${column.offsetHeight}px`;
    el.style.height = 'auto'; // its 20 rows: the minimum
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${el.scrollHeight + border}px`;
    if (column) column.style.minHeight = '';
    // If the page moved anyway, put it back at once ('instant': the site's smooth scrolling
    // would otherwise animate it back).
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
    }
  }, [box]);

  useLayoutEffect(fit, [fit, text]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const media = window.matchMedia(FULL_HEIGHT);
    media.addEventListener('change', fit);
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      // Only a new width rewraps the text; fit's own height change is ignored.
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    void document.fonts?.ready.then(fit);
    return () => {
      media.removeEventListener('change', fit);
      observer.disconnect();
    };
  }, [box, fit]);
}

/**
 * The legal text's box: Markdown in a plain text box, with how to format it above, as tall as its
 * text from tablets up.
 */
export function MarkdownBox({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useFullHeight(box, value);
  return (
    <div className="min-w-0">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Disclosure
        summary="How to format it"
        className={cn('mb-2', textVariants({ size: 'small', tone: 'quiet' }))}
      >
        <dl
          className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]"
          data-cheat-sheet=""
        >
          {CHEAT_SHEET.map(([mark, meaning]) => (
            <div key={mark} className="contents">
              <dt>
                <code className={cn(proseClasses.code, 'whitespace-pre-wrap')}>
                  {mark}
                </code>
              </dt>
              <dd className="max-sm:mb-2">{meaning}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2">Leave a blank line between paragraphs.</p>
      </Disclosure>
      <Textarea
        ref={box}
        id={id}
        value={value}
        rows={20}
        spellCheck
        onChange={(e) => onChange(e.target.value)}
        // eslint-disable-next-line @heisreal/web-ui/no-text-look -- a Markdown editor: monospace so the marks line up; no piece has a code box yet
        className="font-mono text-sm"
      />
    </div>
  );
}
