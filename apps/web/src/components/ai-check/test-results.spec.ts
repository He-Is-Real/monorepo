import type { TestStory } from './admin-api';
import { comparedWith, listsOf, outcomeBadges } from './test-results';

const story = (
  id: string,
  outcome: TestStory['outcome'],
  close = false,
): TestStory => ({
  id,
  title: id,
  expected: { min: 0, max: 24 },
  expectedNote: '',
  rating: null,
  outcome,
  close,
});
const labels = (s: TestStory) => outcomeBadges(s).map((b) => b.label);

describe('a test’s lists (REQ-AIC-093)', () => {
  it('counts a story that couldn’t be made as not as expected, and a change only where both tests have it', () => {
    const lists = listsOf(
      [
        story('same', 'asExpected'),
        story('worse', 'passedByMistake'),
        story('lost', null),
        story('new', 'outOfRange'),
      ],
      [
        story('same', 'asExpected'),
        story('worse', 'asExpected'),
        story('lost', 'asExpected'),
      ],
    );
    const ids = (of: TestStory[]) => of.map((s) => s.id);
    expect(ids(lists.missed)).toEqual(['worse', 'lost', 'new']);
    expect(ids(lists.changed)).toEqual(['worse', 'lost']);
    expect(lists.all).toHaveLength(4);
  });

  it('marks a near miss as close too', () => {
    expect(labels(story('a', 'markedDown', true))).toEqual([
      'Marked down',
      'Close',
    ]);
    expect(labels(story('b', null))).toEqual(['Couldn’t be made']);
  });

  it('says how many more or fewer', () => {
    expect(comparedWith(5, 3, 4)).toBe('2 more than version 4');
    expect(comparedWith(3, 4, 4)).toBe('1 fewer than version 4');
    expect(comparedWith(3, 3, 4)).toBe('The same as version 4');
  });
});
