import type { StoryFields, StoryFormat, SubmissionLimits } from './share-api';
import { NOUN, type Step, themeRule } from './share-steps';
import type { FileState } from './upload-panel';

/**
 * Each step's Continue checks, as the step shows them (one place: the step's own Continue and the
 * steps at the top, which go forward only past steps whose checks pass). Empty: nothing missing.
 * The picture's are the picture gate's (`usePictureGate`), checked after these.
 */
export interface WriteProblems {
  title?: string;
  body?: string;
}

export function writeProblems(fields: {
  title: string;
  body: string;
}): WriteProblems {
  const p: WriteProblems = {};
  if (!fields.title.trim()) p.title = 'Give your story a title.';
  if (!fields.body.trim()) p.body = 'Write your story here.';
  return p;
}

/** The Title step's (a video or audio story). */
export const titleProblem = (title: string): string | null =>
  title.trim() ? null : 'Give your story a title.';

/** The title went while the upload step was open (emptied in another tab, then Reload). */
export const TITLE_GONE =
  'Your story has no title. Give it one on the Title step first.';

/** The upload step's. */
export function mediaProblem(
  title: string,
  format: 'video' | 'audio',
  file: FileState,
): string | null {
  const noun = NOUN[format];
  if (!title.trim()) return TITLE_GONE;
  if (file === 'none') return `Choose your ${noun} to upload.`;
  if (file === 'unfinished') {
    return `Your ${noun} hasn’t finished uploading. Wait for it to finish, or pause it and come back later: your story is saved.`;
  }
  return null;
}

/** The rule submitting checks (themes plan v3), said before the review step. */
export function detailsProblem(
  themeIds: string[],
  { min, max }: SubmissionLimits['themes'],
): string | null {
  return themeIds.length < min || themeIds.length > max
    ? `${themeRule(min, max)}.`
    : null;
}

export const isEmpty = (o: object) => Object.keys(o).length === 0;

/** What a step's Continue checks read, as the page has them now. */
export interface StoryProgress {
  /** A story is under way (started, or a draft carried on). */
  started: boolean;
  /** The person agreed to the latest testimony consent and sharing principles. */
  consented: boolean;
  format: StoryFormat;
  fields: StoryFields;
  /** The upload step's file (a video or audio story). */
  file: FileState;
  /** Whether the upload step's picture still holds it back. */
  picturePending: () => boolean;
  limits: SubmissionLimits;
}

/** Whether a step's Continue would go on now (its own checks, never rules of the nav's). */
export function stepComplete(s: Step, p: StoryProgress): boolean {
  if (s === 'choose') return p.started;
  if (s === 'consent') return p.consented;
  if (s === 'title') return !titleProblem(p.fields.title);
  if (s === 'write') {
    return p.format === 'written'
      ? isEmpty(writeProblems(p.fields)) && !p.picturePending()
      : !mediaProblem(
          p.fields.title,
          p.format === 'audio' ? 'audio' : 'video',
          p.file,
        ) && !p.picturePending();
  }
  if (s === 'details')
    return !detailsProblem(p.fields.themeIds, p.limits.themes);
  return true;
}
