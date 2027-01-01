import type { RatingJob } from '@heisreal/rating-queue';

const RATING_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The rating job in a push from Pub/Sub, `{ message: { data: <base64 JSON> } }`; undefined when it
 * holds none (https://docs.cloud.google.com/pubsub/docs/push).
 */
export function pushedJob(body: unknown): RatingJob | undefined {
  const { data } = fields(fields(body)['message']);
  if (typeof data !== 'string') return undefined;
  try {
    return parseJob(JSON.parse(Buffer.from(data, 'base64').toString('utf8')));
  } catch {
    return undefined;
  }
}

function parseJob(input: unknown): RatingJob | undefined {
  const { ratingId, subject, configId, traceId } = fields(input);
  const { kind, id } = fields(subject);
  if (!matches(RATING_ID, ratingId) || !matches(RECORD_ID, id)) {
    return undefined;
  }
  if (kind !== 'story' && kind !== 'testStory') return undefined;
  if (configId !== undefined && !matches(RECORD_ID, configId)) {
    return undefined;
  }
  return {
    ratingId,
    subject: { kind, id },
    ...(configId === undefined ? {} : { configId }),
    ...(typeof traceId === 'string' ? { traceId } : {}),
  };
}

/** `v`'s own fields, or none when it isn't an object. */
export const fields = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

const matches = (pattern: RegExp, v: unknown): v is string =>
  typeof v === 'string' && pattern.test(v);
