import { PubSub } from '@google-cloud/pubsub';
import {
  note,
  timeExternal,
  traceAttributes,
  traceIdField,
} from '@heisreal/logging/event';
import { withTimeout } from '@heisreal/secrets';
import type { RatingJob, RatingSubject } from './rating-job';

/**
 * The AI check's one switch (`AI_CHECK`, set by OpenTofu for each environment):
 * - `off`: nothing is sent, and the job drops anything that arrives;
 * - `test-stories`: test stories are rated, a story a person sent never is;
 * - `all`: both.
 */
export type AiCheckMode = 'off' | 'test-stories' | 'all';

/** Whether the switch lets this kind of story reach the AI. */
export const mayRate = (
  mode: AiCheckMode,
  kind: RatingSubject['kind'],
): boolean =>
  mode === 'all' || (mode === 'test-stories' && kind === 'testStory');

/** The switch and the topic behind it. A fake stands in for it in tests. */
export interface RatingQueue {
  readonly mode: AiCheckMode;
  /** Resolves once Pub/Sub has the message. */
  publish(job: RatingJob): Promise<void>;
}
export const RATING_QUEUE = Symbol('RATING_QUEUE');

const NAME = /^[A-Za-z0-9_-]{1,255}$/;
const PUBLISH_TIMEOUT_MS = 10_000;
/**
 * One try. The client's own retries go on after we have stopped waiting, so a rating counted as
 * unsent could still be made, beside the one a person then asks for.
 */
const ONE_TRY = { timeout: 8_000, retry: null };
/** Pub/Sub in London, so a message never leaves it. The client needs the port in the name. */
const LONDON_PUBSUB = 'europe-west2-pubsub.googleapis.com:443';

/** `AI_CHECK`: `off` when it isn't set. Any other word stops the start-up. */
export function aiCheckMode(
  env: Record<string, string | undefined> = process.env,
): AiCheckMode {
  const mode = env['AI_CHECK'] || 'off';
  if (mode !== 'off' && mode !== 'test-stories' && mode !== 'all') {
    throw new Error('AI_CHECK must be off, test-stories or all');
  }
  return mode;
}

/** The queue the environment describes: `AI_CHECK`, and unless it is off, `RATING_JOBS_TOPIC`. */
export function ratingQueueFromEnv(
  env: Record<string, string | undefined> = process.env,
): RatingQueue {
  const mode = aiCheckMode(env);
  if (mode === 'off') {
    return {
      mode,
      publish: () => Promise.reject(new Error('The AI check is off')),
    };
  }
  const name = env['RATING_JOBS_TOPIC'] ?? '';
  const projectId = env['GCP_PROJECT'];
  if (!NAME.test(name) || !projectId) {
    throw new Error('AI_CHECK needs RATING_JOBS_TOPIC and GCP_PROJECT');
  }
  const topic = new PubSub({ projectId, apiEndpoint: LONDON_PUBSUB }).topic(
    name,
    { gaxOpts: ONE_TRY },
  );
  return {
    mode,
    publish: async (job) => {
      await withTimeout(
        topic.publishMessage({ json: job, attributes: traceAttributes() }),
        PUBLISH_TIMEOUT_MS,
        'Publishing to Pub/Sub',
      );
    },
  };
}

/** The message itself: these ids and nothing else the caller's object may hold. */
const idsOnly = ({ ratingId, subject, configId }: RatingJob): RatingJob => ({
  ratingId,
  subject: { kind: subject.kind, id: subject.id },
  ...(configId ? { configId } : {}),
  ...traceIdField(),
});

/**
 * Asks for ratings; call it after the commit of whatever they rate. Jobs the switch doesn't allow
 * are left out. Never throws: a job that can't be sent is counted in the log and not sent again, and
 * staff can ask once more with "Check again". Answers how many were sent.
 */
export async function publishRatingJobs(
  queue: RatingQueue,
  jobs: readonly RatingJob[],
): Promise<number> {
  const allowed = jobs.filter((j) => mayRate(queue.mode, j.subject.kind));
  const results = await Promise.allSettled(
    allowed.map((job) =>
      timeExternal('pubsub', () => queue.publish(idsOnly(job)), 'publish'),
    ),
  );
  const unsent = results.filter((r) => r.status === 'rejected').length;
  if (unsent > 0) {
    note(
      { rating: { unsent_count: unsent } },
      {
        severity: 'WARNING',
        message: "Couldn't ask the AI check for a rating",
      },
    );
  }
  return allowed.length - unsent;
}
