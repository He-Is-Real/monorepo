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

/** A range of ratings: its lowest and its highest, each from 0 to 100. */
interface RatingRange {
  min: number;
  max: number;
}

/** Where a group of ratings ends and the next begins, in percent: between 30 and 31, and 74 and 75. */
const CUTS = [30.5, 74.5] as const;
const ENDS = [
  { at: 0, label: '0', move: '' },
  { at: CUTS[0], label: '30', move: '-translate-x-1/2' },
  { at: CUTS[1], label: '75', move: '-translate-x-1/2' },
  { at: 100, label: '100', move: '-translate-x-full' },
];

/**
 * A range of ratings on a line from 0 to 100. Put its numbers beside it: on its own it is
 * `aria-hidden`. With `groups`, the names of the ratings up to 30, 31 to 74 and from 75, it is the
 * tall one: it marks where they meet, and screen readers hear the range. `range` is null while there
 * is none to draw. Pass its place only.
 */
function RatingRangeBar({
  range,
  groups,
  className,
}: {
  range: RatingRange | null;
  groups?: readonly [string, string, string];
  className?: string;
}) {
  const track = (
    <span
      className={cn(
        'relative block rounded-full bg-surface inset-ring inset-ring-border-hover',
        groups ? 'h-3' : 'h-1.5',
      )}
    >
      {range && (
        <span
          className="absolute inset-y-0 min-w-1 rounded-full bg-primary forced-colors:bg-[CanvasText]"
          style={{
            left: `min(${range.min}%, 100% - 0.25rem)`,
            width: `${range.max - range.min}%`,
          }}
        />
      )}
      {groups &&
        CUTS.map((at) => (
          <span
            key={at}
            className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-secondary-text forced-colors:bg-[CanvasText]"
            style={{ left: `${at}%` }}
          />
        ))}
    </span>
  );
  if (!groups)
    return (
      <span
        data-slot="rating-range"
        aria-hidden="true"
        className={cn('block', className)}
      >
        {track}
      </span>
    );
  const widths = [CUTS[0], CUTS[1] - CUTS[0], 100 - CUTS[1]];
  return (
    <div
      data-slot="rating-range"
      role="img"
      aria-label={
        range
          ? `The range ${range.min} to ${range.max} on a line from 0 to 100`
          : 'No range to show'
      }
      className={cn('text-xs text-secondary-text', className)}
    >
      <div className="mb-1.5 flex items-end text-center">
        {groups.map((name, i) => (
          <span
            key={name}
            className="min-w-0 px-0.5"
            style={{ width: `${widths[i]}%` }}
          >
            {name}
          </span>
        ))}
      </div>
      {track}
      <div className="relative mt-1.5 h-[1lh] tabular-nums">
        {ENDS.map(({ at, label, move }) => (
          <span
            key={label}
            className={cn('absolute whitespace-nowrap', move)}
            style={{ left: `${at}%` }}
          >
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

export {
  RatingBar,
  RatingFigure,
  type RatingRange,
  RatingRangeBar,
  RatingScore,
};
