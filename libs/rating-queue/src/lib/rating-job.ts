import { ulid } from '@heisreal/database';

/**
 * A message on `rating-jobs` (libs/contracts worker.yaml, `RatingJob`): have the AI check rate one
 * story. Ids only, never any words.
 */
export interface RatingJob {
  /** The rating's own id (storyRating:<ulid>): a repeated message can't add a second one. */
  ratingId: string;
  subject: RatingSubject;
  /** A saved version or a draft. Without it: the newest saved version when the job runs. */
  configId?: string;
  /** The trace id of the request that asked. {@link publishRatingJobs} adds it. */
  traceId?: string;
}

export interface RatingSubject {
  kind: 'story' | 'testStory';
  id: string;
}

/**
 * A new rating's id. The ratings of one test run are given the same `at`, so their ids share their
 * time part: that is how a run's ratings are found.
 */
export const newRatingId = (at: Date = new Date()): string =>
  ulid(at.getTime());

const RATING_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The message `input` is, without its trace id when that isn't text; undefined when it isn't one. */
export function parseRatingJob(input: unknown): RatingJob | undefined {
  const { ratingId, subject, configId, traceId } = fields(input);
  const { kind, id } = fields(subject);
  if (!matches(RATING_ID, ratingId) || !matches(RECORD_ID, id))
    return undefined;
  if (kind !== 'story' && kind !== 'testStory') return undefined;
  if (configId !== undefined && !matches(RECORD_ID, configId)) return undefined;
  return {
    ratingId,
    subject: { kind, id },
    ...(configId === undefined ? {} : { configId }),
    ...(typeof traceId === 'string' ? { traceId } : {}),
  };
}

const fields = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

const matches = (pattern: RegExp, v: unknown): v is string =>
  typeof v === 'string' && pattern.test(v);
