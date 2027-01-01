import * as React from 'react';
import { cn } from './cn';
import type { StatusTone } from './tag';

/**
 * What a rating from 0 to 100 means, as a colour: 75 or more passes, 50 to 74 needs a look, less
 * doesn't pass. For a rating shown as a `StatusBadge`, and for the pieces below.
 */
export function ratingTone(
  rating: number,
): Extract<StatusTone, 'success' | 'warning' | 'danger'> {
  return rating >= 75 ? 'success' : rating >= 50 ? 'warning' : 'danger';
}

const WORDS = {
  success: 'text-success-text',
  warning: 'text-warning',
  danger: 'text-danger-text',
} as const;
const FILL = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
} as const;

/**
 * A rating from 0 to 100 as a bar: a grey track filled as far as the rating, in its colour. Always
 * `aria-hidden`, and never on its own: put the number beside it (`RatingScore`). Pass its place only.
 * In a row that takes the `surface` colour on hover (`group/rating`), the track turns to the card's,
 * so it still shows.
 */
function RatingBar({
  rating,
  className,
}: {
  rating: number;
  className?: string;
}) {
  return (
    <span
      data-slot="rating-bar"
      aria-hidden="true"
      // In forced colours the browser drops both fills, so the track gets an edge and the fill a
      // system colour.
      className={cn(
        'block h-2 overflow-hidden rounded-full bg-surface group-hover/rating:bg-card forced-colors:border',
        className,
      )}
    >
      <span
        className={cn(
          'block h-full rounded-full forced-colors:bg-[CanvasText]',
          FILL[ratingTone(rating)],
        )}
        style={{ width: `${rating}%` }}
      />
    </span>
  );
}

/** The number beside a `RatingBar`, in the same colour: digits of one width, so a column lines up. */
function RatingScore({
  rating,
  className,
}: {
  rating: number;
  className?: string;
}) {
  return (
    <span
      data-slot="rating-score"
      className={cn(
        'text-right font-semibold tabular-nums',
        WORDS[ratingTone(rating)],
        className,
      )}
    >
      {rating}
      <span className="sr-only"> out of 100</span>
    </span>
  );
}

/** The main rating as a large figure, "35%", in its colour. `label` names it for screen readers. */
function RatingFigure({
  rating,
  label,
  className,
}: {
  rating: number;
  label: string;
  className?: string;
}) {
  return (
    <p
      data-slot="rating-figure"
      className={cn(
        'text-[2.75rem] leading-none font-semibold tracking-tight',
        WORDS[ratingTone(rating)],
        className,
      )}
    >
      <span className="sr-only">{label}: </span>
      {rating}%
    </p>
  );
}

export { RatingBar, RatingFigure, RatingScore };
