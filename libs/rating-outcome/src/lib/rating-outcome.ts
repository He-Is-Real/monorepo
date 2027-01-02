/** A good story is one we expect to pass: this or more, in every area. */
const PASSES = 75;
/** A miss by this much or less is also "close" (AITS-7). */
const CLOSE = 5;

/** The lowest and highest main rating we expect of a test story. */
export interface Range {
  min: number;
  max: number;
}

export type Outcome =
  'asExpected' | 'markedDown' | 'passedByMistake' | 'outOfRange';

/** How a main rating compares with the range we expect. Both null and false with no rating. */
export interface Verdict {
  outcome: Outcome | null;
  close: boolean;
}

export const isGood = (expected: Range) => expected.min >= PASSES;

/** The one judgement of a rating: api-admin's test results and web's AI Test Dataset use it. */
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
