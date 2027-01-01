import {
  checked,
  type DatasetStory,
  groupOf,
  isUnsaved,
  shownOf,
  typed,
} from './dataset-model';

const STORY: DatasetStory = {
  id: 'ts_kite',
  title: 'A made-up kite',
  primaryFormat: 'written',
  expected: { min: 31, max: 74 },
  expectedNote: 'Nonsense about a kite.',
  heldBack: false,
  version: 1,
  changedByEmail: null,
  changedAt: null,
};

test.each([
  [75, 100, 'pass'],
  [75, 75, 'pass'],
  [74, 100, 'marginal'],
  [0, 31, 'marginal'],
  [0, 30, 'fail'],
  [30, 30, 'fail'],
  [0, 100, 'marginal'],
])(
  'a range from %i to %i is in the group %s (REQ-AIC-099)',
  (min, max, group) => expect(groupOf({ min, max })).toBe(group),
);

test('what is typed stays on top of someone else’s change, and what isn’t typed takes it (REQ-AIC-104)', () => {
  const draft = typed(STORY, undefined, { note: 'Typed nonsense.' });
  const theirs = {
    ...STORY,
    expected: { min: 0, max: 20 },
    expectedNote: 'Other nonsense.',
  };
  expect(shownOf(theirs, draft)).toEqual({
    min: '0',
    max: '20',
    note: 'Typed nonsense.',
  });
  expect(checked(theirs, draft).patch).toEqual({
    expectedNote: 'Typed nonsense.',
  });
});

test('an end of the range that wasn’t typed takes someone else’s, and only the typed one is saved (REQ-AIC-104)', () => {
  const mine = { ...STORY, expected: { min: 0, max: 24 } };
  const draft = typed(mine, undefined, { min: '10' });
  const theirs = { ...mine, expected: { min: 0, max: 55 } };
  expect(shownOf(theirs, draft)).toMatchObject({ min: '10', max: '55' });
  expect(checked(theirs, draft)).toMatchObject({
    range: { min: 10, max: 55 },
    patch: { expected: { min: 10 } },
  });
});

test('typed back to what is saved, nothing is unsaved (REQ-AIC-101)', () => {
  const draft = typed(STORY, undefined, { min: '4' });
  expect(isUnsaved(STORY, draft)).toBe(true);
  expect(isUnsaved(STORY, typed(STORY, draft, { min: '31' }))).toBe(false);
});
