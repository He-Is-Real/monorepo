import { PubSub, type Topic } from '@google-cloud/pubsub';
import { note, traceAttributes, traceIdField } from '@heisreal/logging/event';
import { retryOnConflict, runQuery } from '@heisreal/database';
import { withTimeout } from '@heisreal/secrets';
import type { SurrealQueryable } from 'surrealdb';

/**
 * The jobs the result writer opens itself (Joel, 2026-11-07: media-job-table.html,
 * "the writer gets permission to send to the job queue"): an audio file's picture video once a
 * check finds it ready, again when the story's picture changed, the check of a picture video
 * it just made, and the transcribe job of a ready file of a story sent for review (TC4). Like api-user, it writes each job first (in the answer's own transaction) and then
 * sends it, in order per story: transcribe jobs on `transcribe-jobs`, which only a worker with
 * transcription on pulls (TC9), every other kind on `media-jobs`. A send that fails is logged,
 * and the 18:00 resend sends the job from the table (apps/housekeeping).
 */
export const MEDIA_QUEUE = Symbol('MEDIA_QUEUE');

/** A message on `media-jobs` (libs/contracts worker.yaml, `MediaJob`). */
export interface MediaJobMessage {
  jobId: string;
  kind: 'check' | 'render' | 'transcribe';
  videoId: string;
  /**
   * The trace id of the call that opened the job (LG-11 A, Joel 30 Nov 2026): the worker's
   * answer, itself in the trace of the job before. So a story's check, its picture video and that
   * video's check are one timeline.
   */
  traceId?: string;
}

/** fn::media::queue_job's answer, with the job's kind. */
export interface QueuedJob {
  job: string;
  story: string;
  video: string;
  kind: 'check' | 'render' | 'transcribe';
}

/**
 * Puts a job on its topic ({@link routedQueue}); resolves once Pub/Sub has it. A fake stands in
 * for it in tests.
 */
export interface MediaQueue {
  publish(job: MediaJobMessage, orderingKey: string): Promise<void>;
}

const NAME = /^[A-Za-z0-9_-]{1,255}$/;
const PUBLISH_TIMEOUT_MS = 10_000;

/**
 * Pub/Sub's London endpoint, with its port: without one the client dials
 * `europe-west2-pubsub.googleapis.com:undefined`, which gRPC can't resolve, so every publish
 * waited until our time cap (until 2026-12-01).
 */
export const LONDON_PUBSUB = 'europe-west2-pubsub.googleapis.com:443';

/** The part of an ordered Pub/Sub topic {@link publishInOrder} uses. */
export type OrderedTopic = Pick<Topic, 'publishMessage' | 'resumePublishing'>;

/**
 * Publishes `job` under `orderingKey`, failing after `ms`. A failed publish pauses its key in the
 * client, so the key is resumed when it fails or times out. A publish we stopped waiting for that
 * fails later resumes nothing: by then the key's queue may be a newer publish's, and resuming
 * that one would let the story's next job go out beside it, out of order.
 */
export async function publishInOrder(
  topic: OrderedTopic,
  job: MediaJobMessage,
  orderingKey: string,
  ms: number,
): Promise<void> {
  const sent = topic.publishMessage({
    json: job,
    orderingKey,
    // The request's trace id, so the job can be followed.
    attributes: traceAttributes(),
  });
  try {
    await withTimeout(sent, ms, 'Publishing to Pub/Sub');
  } catch (err) {
    // The 18:00 resend sends the job.
    topic.resumePublishing(orderingKey);
    throw err;
  }
}

/**
 * Sends each job on its kind's topic (TC9): a transcribe job on `transcribe`, every other kind on
 * `media`. With no transcribe topic set, a transcribe job is never sent at all (it would reach
 * workers with transcription off): the publish fails, and the job waits in the table.
 */
export function routedQueue(
  media: OrderedTopic,
  transcribe: OrderedTopic | null,
  ms = PUBLISH_TIMEOUT_MS,
): MediaQueue {
  return {
    publish: async (job, orderingKey) => {
      if (job.kind !== 'transcribe') {
        return publishInOrder(media, job, orderingKey, ms);
      }
      if (!transcribe) throw new Error('TRANSCRIBE_JOBS_TOPIC is not set');
      return publishInOrder(transcribe, job, orderingKey, ms);
    },
  };
}

/**
 * `media-jobs` and `transcribe-jobs` on Pub/Sub's London endpoint, or null without
 * MEDIA_JOBS_TOPIC (sending off). TRANSCRIBE_JOBS_TOPIC names the transcribe jobs' topic.
 */
export function mediaQueueFromEnv(
  env: Record<string, string | undefined> = process.env,
): MediaQueue | null {
  const topic = env['MEDIA_JOBS_TOPIC'];
  const transcribeTopic = env['TRANSCRIBE_JOBS_TOPIC'];
  const project = env['GCP_PROJECT'];
  if (!topic || !project) return null;
  if (!NAME.test(topic)) throw new Error('MEDIA_JOBS_TOPIC is malformed');
  if (transcribeTopic && !NAME.test(transcribeTopic)) {
    throw new Error('TRANSCRIBE_JOBS_TOPIC is malformed');
  }
  // UK data: the London endpoint, so the message never leaves London.
  const pubsub = new PubSub({ projectId: project, apiEndpoint: LONDON_PUBSUB });
  const ordered = (name: string) =>
    pubsub.topic(name, { batching: { maxMessages: 1 }, messageOrdering: true });
  return routedQueue(
    ordered(topic),
    transcribeTopic ? ordered(transcribeTopic) : null,
  );
}

/**
 * Sends jobs the writer has already written down, and records each send (sentAt, sends). Never
 * throws: a job that couldn't be sent stays in the table for the 18:00 resend.
 */
export async function sendJobs(
  db: SurrealQueryable,
  queue: MediaQueue | null,
  jobs: readonly QueuedJob[],
): Promise<void> {
  for (const q of jobs) {
    if (!queue) {
      note(
        { media_job: { queue_off: true } },
        {
          severity: 'WARNING',
          message: 'Media queue off: a job waits for the 18:00 resend',
        },
      );
      continue;
    }
    try {
      await queue.publish(
        { jobId: q.job, kind: q.kind, videoId: q.video, ...traceIdField() },
        q.story,
      );
      await retryOnConflict(
        () =>
          runQuery(
            db,
            `UPDATE type::record('mediaJob', $job) SET sentAt = time::now(), sends += 1 RETURN NONE`,
            { job: q.job },
          ),
        { record: `mediaJob:${q.job}` },
      );
    } catch (err) {
      // On the call's event (or its own line after it): the 18:00 resend sends the job.
      note(
        {
          media_job: {
            send_failed: err instanceof Error ? err.name : 'error',
            unsent_id: q.job,
          },
        },
        {
          severity: 'WARNING',
          message: "Couldn't send a media job; the 18:00 resend sends it",
        },
      );
    }
  }
}
