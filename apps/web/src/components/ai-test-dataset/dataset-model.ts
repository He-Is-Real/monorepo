import type { RatingRange } from '@heisreal/web-ui';
import type { TranscriptParagraph } from '@/lib/public-stories';

/** api-admin's `RatingTestStoryListItem`: a test story without its words. */
export interface DatasetStory {
  id: string;
  title: string;
  primaryFormat: 'video' | 'audio' | 'written';
  expected: RatingRange;
  expectedNote: string;
  /** In the validation set, which only the final check rates; the rest are the training set. */
  heldBack: boolean;
  version: number;
  /** Can be null on a changed story: `changedAt` says whether it was changed. */
  changedByEmail: string | null;
  changedAt: string | null;
}

/** What only a story's own route gives. */
export interface Words {
  body: string | null;
  transcript: TranscriptParagraph[] | null;
}

/** api-admin's `SaveRatingTestStory`. */
export interface StoryPatch {
  /** An end left out stays as it is. */
  expected?: Partial<RatingRange>;
  expectedNote?: string;
}

export type Group = 'pass' | 'marginal' | 'fail';

/** The groups, and the range each one's quick choice gives. */
export const GROUPS: Record<Group, { label: string; range: RatingRange }> = {
  pass: { label: 'Should pass', range: { min: 75, max: 100 } },
  marginal: { label: 'Marginal', range: { min: 31, max: 74 } },
  fail: { label: 'Clear fail', range: { min: 0, max: 30 } },
};

export const groupOf = ({ min, max }: RatingRange): Group =>
  min >= GROUPS.pass.range.min
    ? 'pass'
    : max <= GROUPS.fail.range.max
      ? 'fail'
      : 'marginal';

/** What is typed on a story and not saved; what is left out is as it was saved. */
export interface Draft {
  min?: string;
  max?: string;
  note?: string;
}

/** What the form shows: what is typed, else what is saved. */
export const shownOf = (story: DatasetStory, draft: Draft = {}) => ({
  min: draft.min ?? String(story.expected.min),
  max: draft.max ?? String(story.expected.max),
  note: draft.note ?? story.expectedNote,
});

/**
 * `draft` with one thing more typed. Typed back to what is saved, it is no longer part of it. Each end
 * of the range is kept on its own: one nobody typed follows what is saved, also by someone else.
 */
export function typed(
  story: DatasetStory,
  draft: Draft | undefined,
  now: Partial<ReturnType<typeof shownOf>>,
): Draft {
  const saved = shownOf(story);
  const { min, max, note } = { ...shownOf(story, draft), ...now };
  return {
    ...(min !== saved.min && { min }),
    ...(max !== saved.max && { max }),
    ...(note !== saved.note && { note }),
  };
}

const NOTE_MAX = 500;

const whole = (text: string): number | null =>
  /^\d+$/.test(text.trim()) && Number(text) <= 100 ? Number(text) : null;

/** What the form holds: the range once it is one, what is wrong, and what saving would change. */
export function checked(story: DatasetStory, draft: Draft | undefined) {
  const shown = shownOf(story, draft);
  const min = whole(shown.min);
  const max = whole(shown.max);
  const note = shown.note.trim();
  // Counted as api-admin counts: characters, not UTF-16 units.
  const length = [...note].length;
  const rangeError =
    min === null || max === null
      ? 'Give both as whole numbers from 0 to 100.'
      : min > max
        ? 'The lowest rating can’t be above the highest. Change one of them.'
        : null;
  const range =
    min === null || max === null || rangeError ? null : { min, max };
  const changesMin = min !== story.expected.min;
  const changesMax = max !== story.expected.max;
  const changesRange = changesMin || changesMax;
  const changesNote = note !== story.expectedNote;
  return {
    range,
    rangeError,
    noteError: !length
      ? 'Write a note: why do we expect this range?'
      : length > NOTE_MAX
        ? `Keep the note to ${NOTE_MAX} characters or fewer. It has ${length}.`
        : null,
    changesRange,
    changesNote,
    patch: {
      ...(range &&
        changesRange && {
          expected: {
            ...(changesMin && { min: range.min }),
            ...(changesMax && { max: range.max }),
          },
        }),
      ...(changesNote && { expectedNote: note }),
    } satisfies StoryPatch,
  };
}

/** Whether saving `draft` would change the story. */
export function isUnsaved(
  story: DatasetStory,
  draft: Draft | undefined,
): boolean {
  if (!draft) return false;
  const { changesRange, changesNote } = checked(story, draft);
  return changesRange || changesNote;
}
