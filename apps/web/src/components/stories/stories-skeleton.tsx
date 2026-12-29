import type { CSSProperties } from 'react';
import { Skeleton } from '@heisreal/web-ui';
import { CARD } from '@/lib/card-metrics';
import { layoutHeights, layoutStyle } from '@/lib/masonry';
import { CARD_FRAME, CardMetrics } from './story-card';
import { MasonryBox } from './story-masonry';

/** A picture's shape (null: a written story without one) and the lines of words under the title. */
const CARDS = [
  { aspect: 16 / 9, lines: 2 },
  { aspect: null, lines: CARD.quote.maxLines },
  { aspect: 4 / 3, lines: 1 },
] as const;
type Shape = (typeof CARDS)[number];

/** The shape's height in px on a card this wide: story-card.tsx's parts, one line each. */
const heightOf = ({ aspect, lines }: Shape, width: number) =>
  (aspect ? width / aspect : 0) +
  2 * CARD.pad +
  CARD.meta.line +
  CARD.meta.after +
  CARD.title.line +
  CARD.title.after +
  lines * (aspect ? CARD.excerpt : CARD.quote).line +
  CARD.themes.before +
  CARD.themes.row;

const LAYOUTS = layoutHeights((band) =>
  CARDS.map((shape) => heightOf(shape, band.widest)),
).cards;

/**
 * Grey story cards while stories load: the real card's box and line heights in the real masonry,
 * so the page keeps its shape when the stories arrive. One card in a single column, three
 * otherwise, and none without JavaScript, when the stories never come. Nothing in it is read out
 * or takes focus: the page says what is loading.
 */
export function StoriesSkeleton() {
  return (
    <MasonryBox>
      <ul aria-hidden="true" className="masonry noscript:hidden">
        {CARDS.map((shape, i) => (
          <li
            key={i}
            className={i > 0 ? 'max-[640px]:hidden' : undefined}
            style={layoutStyle(LAYOUTS[i]) as CSSProperties}
          >
            <CardSkeleton {...shape} />
          </li>
        ))}
      </ul>
    </MasonryBox>
  );
}

function CardSkeleton({ aspect, lines }: Shape) {
  const line = aspect ? 'h-(--card-excerpt-line)' : 'h-(--card-quote-line)';
  return (
    <div data-story-skeleton="" className={CARD_FRAME}>
      <CardMetrics />
      {aspect && (
        <Skeleton
          className="w-full shrink-0 rounded-none"
          style={{ aspectRatio: String(aspect) }}
        />
      )}
      <div className="p-(--card-pad)">
        <div className="mb-(--card-meta-after) flex h-(--card-meta-line) items-center">
          <Skeleton className="h-2 w-[45%]" />
        </div>
        <div className="mb-(--card-title-after) flex h-(--card-title-line) items-center">
          <Skeleton className="h-3.5 w-[88%]" />
        </div>
        {Array.from({ length: lines }, (_, i) => (
          <div key={i} className={`flex items-center ${line}`}>
            <Skeleton
              className={`h-2.5 ${i === lines - 1 ? 'w-[62%]' : 'w-full'}`}
            />
          </div>
        ))}
        <Skeleton className="mt-(--card-themes-before) h-(--card-themes-row) w-16 rounded-full" />
      </div>
    </div>
  );
}
