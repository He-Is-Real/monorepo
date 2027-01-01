import { trimNote } from '../block-list/block-list.controller';
import { invalid } from './answers';
import { onlyFields } from './rating-config-input';

/** The longest note, in characters. */
const NOTE_MAX = 500;

/** What a save changes: what is left out stays as it is. */
export interface TestStoryPatch {
  expected?: { min?: number; max?: number };
  expectedNote?: string;
}

/** `SaveRatingTestStory`'s body, a JSON Merge Patch: the range (one end or both), the note, or both. */
export function parseTestStoryPatch(body: unknown): TestStoryPatch {
  const { expected, expectedNote } = onlyFields(
    body,
    ['expected', 'expectedNote'],
    '',
  );
  if (expected === undefined && expectedNote === undefined) {
    throw invalid('', 'required', 'A range, a note or both.');
  }
  return {
    ...(expected === undefined ? {} : { expected: rangePatch(expected) }),
    ...(expectedNote === undefined ? {} : { expectedNote: note(expectedNote) }),
  };
}

function rangePatch(value: unknown): { min?: number; max?: number } {
  const ends = Object.entries(
    onlyFields(value, ['min', 'max'], '/expected'),
  ).map(([end, score]) => {
    if (
      typeof score !== 'number' ||
      !Number.isInteger(score) ||
      score < 0 ||
      score > 100
    ) {
      throw invalid(
        `/expected/${end}`,
        'out_of_range',
        'A whole number from 0 to 100.',
      );
    }
    return [end, score];
  });
  if (ends.length === 0) {
    throw invalid('/expected', 'required', 'A lowest, a highest or both.');
  }
  return Object.fromEntries(ends);
}

function note(value: unknown): string {
  const text = typeof value === 'string' ? trimNote(value) : '';
  if (text === '') {
    throw invalid('/expectedNote', 'required', 'The note is required.');
  }
  // Counted as the database counts: characters, not UTF-16 units.
  if ([...text].length > NOTE_MAX) {
    throw invalid(
      '/expectedNote',
      'too_long',
      `Keep the note to ${NOTE_MAX} characters or fewer.`,
    );
  }
  return text;
}
