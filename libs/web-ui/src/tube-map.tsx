import * as React from 'react';
import { cn } from './cn';
import { Text } from './text';

/** A named place on the map, and where pressing it goes. */
export type TubeStation = { label: string; href: string };

/** One scored stop on the output line: 0 to 100, or null while there is no score. */
export type TubeStop = TubeStation & { id: string; score: number | null };

/** Stations that merge into one: the story's parts, or the configuration's. */
export type TubeBranch = TubeStation & { parts: readonly TubeStation[] };

export type TubeMapProps = {
  /** The whole map in words, for screen readers. */
  label: string;
  /** What the map is drawn for, above the drawing: long words wrap. None: nothing above it. */
  title?: string;
  /** The upper and the lower input line. */
  branches: readonly [TubeBranch, TubeBranch];
  /** The lower line's state, beside its name ("Live", "Draft"). */
  state: { label: string; tone: 'success' | 'warning' };
  /** Where both input lines meet. */
  interchange: TubeStation;
  stops: readonly TubeStop[];
  /** The end of the line: the main score, and the words under it. */
  terminus: TubeStation & { score: number | null };
  className?: string;
};

/*
 * The drawing's own units. Input stations are 48 apart and every station has a 48 by 48 area to
 * press, drawn at 0.92 of its size or more, so each is at least 44 px on every screen.
 */
const GAP = 48;
const SMALLEST = 0.92;
const LEFT = -90;
const TOP = -34;
const PART_X = 90;
const MERGE_X = 230;
const MEET_X = 350;
const FIRST_STOP = 430;
const STOP_GAP = 70;
/** A slanted stop's name keeps to the height above the line. */
const LONGEST_NAME = 20;

type Tone = 'success' | 'warning' | 'danger' | 'none';
/** As the rating bars: 75 and up passes, 50 to 74 is a warning, under 50 is danger. */
const toneOf = (score: number | null): Tone =>
  score === null
    ? 'none'
    : score >= 75
      ? 'success'
      : score >= 50
        ? 'warning'
        : 'danger';
const DOT: Record<Tone, string> = {
  success: 'fill-success stroke-card',
  warning: 'fill-warning stroke-card',
  danger: 'fill-danger stroke-card',
  none: 'fill-card stroke-brand',
};
const WORDS: Record<Tone, string> = {
  success: 'fill-success-text',
  warning: 'fill-warning',
  danger: 'fill-danger-text',
  none: 'fill-secondary-text',
};
const END: Record<Tone, string> = {
  success: 'fill-success/10 stroke-success',
  warning: 'fill-warning/10 stroke-warning',
  danger: 'fill-danger/10 stroke-danger',
  none: 'fill-surface stroke-border-hover',
};

const short = (name: string) =>
  [...name].length > LONGEST_NAME
    ? `${[...name]
        .slice(0, LONGEST_NAME - 1)
        .join('')
        .trimEnd()}…`
    : name;

/** One station: a link, with a 48 by 48 area to press round `x`, `y`. */
function Station({
  href,
  name,
  x,
  y,
  children,
}: {
  href: string;
  /**
   * What it says to screen readers, when its drawn words are short for it. The drawn words are in it,
   * in order: two drawn beside each other have a space between, as `name` does.
   */
  name?: string;
  x: number;
  y: number;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      aria-label={name}
      className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring hover:[&_text]:underline focus-visible:[&_text]:underline"
    >
      <rect
        x={x - GAP / 2}
        y={y - GAP / 2}
        width={GAP}
        height={GAP}
        className="fill-transparent"
      />
      {children}
    </a>
  );
}

const rail = 'fill-none stroke-brand [stroke-linecap:round] [stroke-width:6]';
const dot = 'fill-card stroke-brand [stroke-width:3]';
const smallWords = 'fill-secondary-text text-[12px]';
const boldWords = 'fill-foreground text-[14px] font-semibold';

/** The last box, as wide as its words need. */
const END_WIDTH = 84;

/** A smooth line from one station to another, level at both ends. */
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const turn = x1 + (x2 - x1 === 140 ? 60 : 40);
  return `M${x1},${y1} H${turn} C${turn + 40},${y1} ${x2 - 40},${y2} ${x2},${y2}`;
};

/**
 * A tube map of how two inputs become scores: each input's parts merge into one station, both meet
 * at the interchange, and one line runs through a stop per score to the main one. An inline drawing
 * in the theme's colours; every station is a link. On a narrow screen it scrolls sideways inside its
 * box, under its title, never the page. The AI check's page.
 */
export function TubeMap({
  label,
  title,
  branches: [upper, lower],
  state,
  interchange,
  stops,
  terminus,
  className,
}: TubeMapProps) {
  const upperY = upper.parts.map((_, i) => 40 + i * GAP);
  const lowerY = lower.parts.map(
    (_, i) => 40 + upper.parts.length * GAP + 12 + i * GAP,
  );
  const middle = (ys: number[]) => (ys[0] + ys[ys.length - 1]) / 2;
  const upperMerge = middle(upperY);
  const lowerMerge = middle(lowerY);
  const line = (upperMerge + lowerMerge) / 2;
  const endX = FIRST_STOP + STOP_GAP * Math.max(stops.length - 1, 0) + 45;
  const width = endX + END_WIDTH + 5 - LEFT;
  const height = lowerY[lowerY.length - 1] + 40 - TOP;
  // The first of the lowest: the stop the main score is.
  const scored = stops.flatMap((s) => (s.score === null ? [] : [s.score]));
  const lowest =
    terminus.score === null || scored.length === 0
      ? -1
      : stops.findIndex((s) => s.score === Math.min(...scored));
  const end = toneOf(terminus.score);
  const stateWidth = state.label.length * 7.5 + 26;
  const nameWidth = lower.label.length * 7.5;
  return (
    <div
      data-slot="tube-map"
      className={cn('rounded-2xl border border-border bg-card', className)}
    >
      {title && (
        <Text
          tone="normal"
          weight="bold"
          className="px-4 pt-4 [overflow-wrap:anywhere]"
          data-tube-map-title=""
        >
          {title}
        </Text>
      )}
      <div className="overflow-x-auto rounded-2xl p-4">
        <svg
          role="group"
          aria-label={label}
          viewBox={`${LEFT} ${TOP} ${width} ${height}`}
          style={{ minWidth: Math.ceil(width * SMALLEST) }}
          className="block h-auto w-full"
        >
          {(
            [
              ['Input', (PART_X + MERGE_X) / 2 + 15],
              ['Output', (MEET_X + endX) / 2 + 20],
            ] as const
          ).map(([words, x]) => (
            <text
              key={words}
              x={x}
              y={0}
              textAnchor="middle"
              className="fill-secondary-text text-[20px] font-bold tracking-[0.08em] uppercase"
            >
              {words}
            </text>
          ))}
          {[
            ...upperY.map((y) => [y, upperMerge]),
            ...lowerY.map((y) => [y, lowerMerge]),
          ].map(([from, to]) => (
            <path
              key={from}
              d={curve(PART_X, from, MERGE_X, to)}
              className={rail}
            />
          ))}
          {[upperMerge, lowerMerge].map((y) => (
            <path
              key={y}
              d={curve(MERGE_X, y, MEET_X, line)}
              className={rail}
            />
          ))}
          <path d={`M${MEET_X},${line} H${endX - 3}`} className={rail} />

          {(
            [
              [upper, upperY],
              [lower, lowerY],
            ] as const
          ).map(([branch, ys]) =>
            branch.parts.map((part, i) => (
              <Station key={part.label} href={part.href} x={PART_X} y={ys[i]}>
                <circle cx={PART_X} cy={ys[i]} r={8} className={dot} />
                <text
                  x={PART_X - 16}
                  y={ys[i] + 4}
                  textAnchor="end"
                  className={smallWords}
                >
                  {part.label}
                </text>
              </Station>
            )),
          )}
          <Station href={upper.href} x={MERGE_X} y={upperMerge}>
            <circle cx={MERGE_X} cy={upperMerge} r={9} className={dot} />
            <text
              x={MERGE_X}
              y={upperMerge - 18}
              textAnchor="middle"
              className={boldWords}
            >
              {upper.label}
            </text>
          </Station>
          <Station
            href={lower.href}
            name={`${lower.label}, ${state.label}`}
            x={MERGE_X}
            y={lowerMerge}
          >
            <circle cx={MERGE_X} cy={lowerMerge} r={9} className={dot} />
            <text x={MERGE_X + 16} y={lowerMerge + 32} className={boldWords}>
              {`${lower.label} `}
            </text>
            <rect
              x={MERGE_X + 22 + nameWidth}
              y={lowerMerge + 17}
              width={stateWidth}
              height={21}
              rx={10.5}
              className={
                state.tone === 'success' ? 'fill-success/10' : 'fill-warning/10'
              }
            />
            <circle
              cx={MERGE_X + 33 + nameWidth}
              cy={lowerMerge + 27.5}
              r={3.5}
              className={
                state.tone === 'success' ? 'fill-success' : 'fill-warning'
              }
            />
            <text
              x={MERGE_X + 41 + nameWidth}
              y={lowerMerge + 32}
              className={cn(
                'text-[14px] font-semibold',
                state.tone === 'success' ? 'fill-success-text' : 'fill-warning',
              )}
            >
              {state.label}
            </text>
          </Station>
          <Station href={interchange.href} x={MEET_X} y={line}>
            <circle
              cx={MEET_X}
              cy={line}
              r={32}
              className="fill-card stroke-warning [stroke-width:3]"
            />
            <text
              x={MEET_X}
              y={line + 5}
              textAnchor="middle"
              className={boldWords}
            >
              {interchange.label}
            </text>
          </Station>

          {stops.map((stop, i) => {
            const x = FIRST_STOP + STOP_GAP * i;
            const tone = toneOf(stop.score);
            const isLowest = i === lowest;
            return (
              <Station
                key={stop.id}
                href={stop.href}
                name={`${stop.label}: ${stop.score ?? 'no score'}`}
                x={x}
                y={line}
              >
                <title>{stop.label}</title>
                <circle
                  cx={x}
                  cy={line}
                  r={isLowest ? 11 : 8}
                  className={cn('[stroke-width:2.5]', DOT[tone])}
                />
                <text
                  x={x + 6}
                  y={line - 12}
                  transform={`rotate(-45 ${x + 6} ${line - 12})`}
                  className={cn(
                    'text-[12px]',
                    isLowest
                      ? 'fill-foreground font-semibold'
                      : 'fill-secondary-text',
                  )}
                >
                  {`${short(stop.label)} `}
                </text>
                <text
                  x={x}
                  y={line + (isLowest ? 30 : 26)}
                  textAnchor="middle"
                  className={cn('text-[13px] font-semibold', WORDS[tone])}
                >
                  {stop.score ?? '–'}
                </text>
              </Station>
            );
          })}
          <Station
            href={terminus.href}
            name={`Main rating: ${terminus.score === null ? 'none' : `${terminus.score}%`}, ${terminus.label}`}
            x={endX + END_WIDTH / 2}
            y={line}
          >
            <rect
              x={endX}
              y={line - 30}
              width={END_WIDTH}
              height={60}
              rx={8}
              strokeDasharray="5 4"
              className={cn('[stroke-width:1.5]', END[end])}
            />
            <text
              x={endX + END_WIDTH / 2}
              y={line - 4}
              textAnchor="middle"
              className={cn('text-[22px] font-semibold', WORDS[end])}
            >
              {terminus.score === null ? '– ' : `${terminus.score}% `}
            </text>
            <text
              x={endX + END_WIDTH / 2}
              y={line + 18}
              textAnchor="middle"
              className={smallWords}
            >
              {terminus.label}
            </text>
          </Station>
        </svg>
      </div>
    </div>
  );
}
