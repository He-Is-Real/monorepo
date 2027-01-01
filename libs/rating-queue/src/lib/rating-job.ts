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
