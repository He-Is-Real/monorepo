import type { RunRatingRow } from './test-stories.store';

/** A test still missing ratings after this long has finished: its messages are gone (10 minutes). */
export const RUN_LIMIT_MS = 10 * 60_000;

/** A good story is one we expect to pass: this or more, in every area. */
const PASSES = 75;
/** A miss by this much or less is also "close" (AITS-7). */
const CLOSE = 5;

export interface Run {
  startedAt: string;
  total: number;
  rated: number;
  failed: number;
  finished: boolean;
}

export type Outcome =
  'asExpected' | 'markedDown' | 'passedByMistake' | 'outOfRange';

/** How a main rating compares with the range we expect. Both null and false with no rating. */
export interface Verdict {
  outcome: Outcome | null;
  close: boolean;
}

export interface RunSummary {
  asExpected: number;
  total: number;
  goodMarkedDown: number;
  goodTotal: number;
  badPassed: number;
  badOutOfRange: number;
  badTotal: number;
  couldntBeMade: number;
}

interface Range {
  min: number;
  max: number;
}

interface FoundRun {
  run: Run;
  ratings: Map<string, RunRatingRow>;
}

const isGood = (expected: Range) => expected.min >= PASSES;

export function judge(
  expected: Range,
  main: number | null | undefined,
): Verdict {
  if (main === null || main === undefined)
    return { outcome: null, close: false };
  const missedBy = Math.max(expected.min - main, main - expected.max);
  if (missedBy <= 0) return { outcome: 'asExpected', close: false };
  const close = missedBy <= CLOSE;
  if (isGood(expected) && main < expected.min) {
    return { outcome: 'markedDown', close };
  }
  return {
    outcome:
      !isGood(expected) && main >= PASSES ? 'passedByMistake' : 'outOfRange',
    close,
  };
}

/** Crockford's base 32, which ULIDs are written in. */
const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LENGTH = 10;

/** The moment a ULID's first ten characters hold, in milliseconds. */
const timeOf = (part: string) =>
  [...part].reduce((ms, c) => ms * 32 + BASE32.indexOf(c), 0);

/**
 * The newest run over `stories`. No run is stored (AITS-10): the ratings one press asks for have ids
 * with the same time part, which is when it was pressed. One rating alone with its time part is an
 * Admin's check of a single test story, not a run.
 */
export function newestRun(
  stories: { id: string }[],
  ratings: RunRatingRow[],
  now: number,
): FoundRun | null {
  const ids = new Set(stories.map((s) => s.id));
  const runs = new Map<string, Map<string, RunRatingRow>>();
  for (const rating of ratings) {
    if (!ids.has(rating.story)) continue;
    const part = rating.id.slice(0, TIME_LENGTH);
    runs.set(
      part,
      (runs.get(part) ?? new Map<string, RunRatingRow>()).set(
        rating.story,
        rating,
      ),
    );
  }
  // A ULID's time part sorts as its time does.
  const newest = [...runs]
    .filter(([, found]) => found.size > 1)
    .sort(([a], [b]) => (a < b ? 1 : -1))[0];
  if (!newest) return null;
  const [part, found] = newest;
  const startedAt = timeOf(part);
  const failed = [...found.values()].filter((r) => r.error).length;
  return {
    run: {
      startedAt: new Date(startedAt).toISOString(),
      total: stories.length,
      rated: found.size - failed,
      failed,
      finished: found.size >= stories.length || now - startedAt >= RUN_LIMIT_MS,
    },
    ratings: found,
  };
}

/** The run's counts, by the same judgement as each story's own. All zero but the totals before one. */
export function summarise(
  stories: { id: string; expected: Range }[],
  found: FoundRun | null,
): RunSummary {
  const judged = stories.map((s) => ({
    good: isGood(s.expected),
    outcome: judge(s.expected, found?.ratings.get(s.id)?.main).outcome,
  }));
  const count = (outcome: Outcome, good?: boolean) =>
    judged.filter(
      (j) => j.outcome === outcome && (good === undefined || j.good === good),
    ).length;
  const goodTotal = judged.filter((j) => j.good).length;
  return {
    asExpected: count('asExpected'),
    total: stories.length,
    goodMarkedDown: count('markedDown'),
    goodTotal,
    badPassed: count('passedByMistake'),
    badOutOfRange: count('outOfRange', false),
    badTotal: stories.length - goodTotal,
    // A story a finished run never heard back about couldn't be made either.
    couldntBeMade: !found
      ? 0
      : found.run.finished
        ? found.run.total - found.run.rated
        : found.run.failed,
  };
}
