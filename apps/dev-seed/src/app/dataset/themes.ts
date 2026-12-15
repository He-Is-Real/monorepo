import type { ThemeCategoryFixture, ThemeFixture } from './types';

/** A fixed, valid ULID for fixture `n` of a kind, so ids (and ?theme= links) survive resets. */
const seedId = (kind: 'CATEG' | 'THEME', n: number) =>
  `01JBSEED${kind}${String(n).padStart(13, '0')}`;

// The categories data script 0008 makes from the old groups (themes plan v3): Topics (the old
// "theme" group, all highlighted), Journeys and Feelings. Other is the schema's fixed category.
export const CATEGORIES: ThemeCategoryFixture[] = [
  { key: 'topics', id: seedId('CATEG', 1), name: 'Topics' },
  { key: 'journeys', id: seedId('CATEG', 2), name: 'Journeys' },
  { key: 'feelings', id: seedId('CATEG', 3), name: 'Feelings' },
];

// The browse list (project content/browse.md). Feelings highlights Hope, so home has more than
// one row; Gratitude is highlighted with no story yet (shown, "No stories yet"); Waiting is
// in Other and on one story only (related stories when none share a theme).
export const THEMES: ThemeFixture[] = (
  [
    ['healing', 'Healing', 'topics', true],
    ['addiction', 'Addiction', 'topics', true],
    ['loss', 'Loss', 'topics', true],
    ['depression', 'Depression', 'topics', true],
    ['relationships', 'Relationships', 'topics', true],
    ['loneliness', 'Loneliness', 'topics', true],
    ['illness', 'Illness', 'topics', true],
    ['parenting', 'Parenting', 'topics', true],
    ['faith', 'Faith', 'journeys', false],
    ['answered-prayers', 'Answered Prayers', 'journeys', false],
    ['forgiveness', 'Forgiveness', 'journeys', false],
    ['salvation', 'Salvation', 'journeys', false],
    ['doubt', 'Doubt', 'journeys', false],
    ['hope', 'Hope', 'feelings', true],
    ['peace', 'Peace', 'feelings', false],
    ['grief', 'Grief', 'feelings', false],
    ['joy', 'Joy', 'feelings', false],
    ['gratitude', 'Gratitude', 'feelings', true],
    ['waiting', 'Waiting', 'other', false],
  ] as const
).map(([key, name, category, highlighted], i) => ({
  key,
  id: seedId('THEME', i + 1),
  name,
  category,
  ...(highlighted ? { highlighted: true as const } : {}),
}));
