import type { StatusTone } from '@heisreal/web-ui';
import type { TestResults, TestRun, TestStory } from './admin-api';

/** `working`: the stories a test shows one by one. `heldBack`: the final check's, counts only. */
export type TestSet = 'working' | 'heldBack';

/** Which of the working stories the list shows. */
export type Shown = 'missed' | 'changed' | 'all';

export const runOf = (
  results: TestResults | null,
  set: TestSet,
): TestRun | null =>
  (set === 'working' ? results?.run : results?.finalCheck?.run) ?? null;

/** The set whose run is still going, if one is. */
export const underway = (results: TestResults): TestSet | null =>
  (['working', 'heldBack'] as const).find(
    (set) => runOf(results, set)?.finished === false,
  ) ?? null;

/** How the AI did on one story of a finished test, as badges. */
export function outcomeBadges(
  story: Pick<TestStory, 'outcome' | 'close'>,
): { tone: StatusTone; label: string }[] {
  switch (story.outcome) {
    case null:
      return [{ tone: 'neutral', label: 'Couldn’t be made' }];
    case 'asExpected':
      return [{ tone: 'success', label: 'As expected' }];
  }
  const miss = {
    passedByMistake: { tone: 'danger', label: 'Passed by mistake' },
    markedDown: { tone: 'danger', label: 'Marked down' },
    outOfRange: { tone: 'warning', label: 'Out of expected range' },
  } as const;
  return [
    miss[story.outcome],
    ...(story.close ? [{ tone: 'neutral', label: 'Close' } as const] : []),
  ];
}

/**
 * The stories each list holds. `changed`: those whose outcome differs from `other`'s, the test
 * compared with; a story only one of the two holds is no change.
 */
export function listsOf(
  data: TestStory[],
  other: TestStory[] | null,
): Record<Shown, TestStory[]> {
  const before = new Map(other?.map((s) => [s.id, s.outcome]));
  return {
    missed: data.filter((s) => s.outcome !== 'asExpected'),
    changed: data.filter(
      (s) => before.has(s.id) && before.get(s.id) !== s.outcome,
    ),
    all: data,
  };
}

/** "2 more than version 4": how many more or fewer are as expected than in the test compared with. */
export function comparedWith(now: number, before: number, version: number) {
  const more = now - before;
  const than = `version ${version}`;
  return more === 0
    ? `The same as ${than}`
    : `${Math.abs(more)} ${more > 0 ? 'more' : 'fewer'} than ${than}`;
}
