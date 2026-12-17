import { createHmac, timingSafeEqual } from 'node:crypto';
import { PubSub, type Topic } from '@google-cloud/pubsub';
import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Module,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { SURREAL } from '@heisreal/database';
import { NoRoleRequired } from '@heisreal/roles';
import { SecretsService, withTimeout } from '@heisreal/secrets';
import type { Request } from 'express';
import type { Surreal } from 'surrealdb';
import {
  BUNNY_CAPTIONS,
  type BunnyCaptions,
} from '@heisreal/story-cards/captions';
import { syncVideoCaptions } from '@heisreal/story-cards/captions-store';
import { VIDEO_ID } from '@heisreal/story-cards/bunny-stream';
import {
  currentEvent,
  note,
  traceAttributes,
  traceIdField,
} from '@heisreal/logging/event';
import {
  markJobSent,
  newUpload,
  queueCheckJob,
  unsentStoryJobs,
} from './media.store';

/**
 * Bunny Stream's webhook (`POST /v1/webhooks/bunny`, M2 plan item 13; media-worker-final.html):
 * Bunny tells us a video finished encoding, failed or was deleted; we check the message really is
 * Bunny's, for our library, write a check job for its file to the mediaJob table first (a new
 * reason for an open job is added to it), then send the job on `media-jobs` for the media
 * worker, which asks Bunny itself (the notice only says "go and look"), and then record the send
 * (sentAt, sends). The answer comes back through the result writer (apps/workflow).
 *
 * Bunny signs each call (https://bunny.net/docs/stream-webhook): `X-BunnyStream-Signature` is the
 * lowercase hex HMAC-SHA256 of the exact body, keyed with the library's read-only API key, with
 * `X-BunnyStream-Signature-Version: v1` and `X-BunnyStream-Signature-Algorithm: hmac-sha256`. A bad
 * signature answers 401, which Bunny doesn't retry. We answer 200 only once Pub/Sub has the job;
 * if it can't take it, 503, and Bunny tries again (about 30 seconds up to 2 hours apart, for about
 * 4 hours); the job is in the table either way, so the nightly resend sends it too. Redeliveries
 * and duplicates are harmless: each message means "look at Bunny now", and the writer applies an
 * answer only if no newer one is in.
 *
 * A finished upload (status 7) is acted on too (REQ-TRN-026): when the file has an older upload's
 * transcript, it goes and a transcribe job opens ({@link newUpload}).
 */
export class BunnyWebhookVerificationError extends Error {
  override name = 'BunnyWebhookVerificationError';
}

export interface BunnySignatureHeaders {
  signature: string | undefined;
  version: string | undefined;
  algorithm: string | undefined;
}

const SIGNATURE = /^[0-9a-f]{64}$/;

/** Throws {@link BunnyWebhookVerificationError} unless `body` is signed with `key` as Bunny signs. */
export function verifyBunnySignature(
  key: string,
  headers: BunnySignatureHeaders,
  body: Buffer,
): void {
  // An empty key would let anyone sign: never accept one (a secret version added empty).
  if (key.length < 16) {
    throw new BunnyWebhookVerificationError('no usable key');
  }
  if (headers.version !== 'v1' || headers.algorithm !== 'hmac-sha256') {
    throw new BunnyWebhookVerificationError('not a v1 hmac-sha256 signature');
  }
  if (!headers.signature || !SIGNATURE.test(headers.signature)) {
    throw new BunnyWebhookVerificationError('missing or malformed signature');
  }
  const expected = createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(body)
    .digest();
  const given = Buffer.from(headers.signature, 'hex');
  if (!timingSafeEqual(given, expected)) {
    throw new BunnyWebhookVerificationError('signature mismatch');
  }
}

/**
 * Bunny's video statuses we act on, as the job's reason (https://bunny.net/docs/stream-webhook):
 * 3 finished, 5 failed and 32 deleted (Joel, 2026-11-07: "bunny_deleted as a reason is ok too",
 * so a video deleted at Bunny by mistake hides its story at once).
 */
const REASONS: ReadonlyMap<unknown, string> = new Map([
  [3, 'bunny_finished'],
  [5, 'bunny_failed'],
  [32, 'bunny_deleted'],
]);
/**
 * "PresignedUploadFinished": Bunny sends it for every upload to a video, the first and any later
 * one, and not when it encodes a video again (tried on dev, 17 December 2026).
 */
const UPLOAD_FINISHED = 7;
/** When Bunny says an event happened, in UTC: the same on every redelivery. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d{1,9})?Z$/;
const EVENT_ID = /^[A-Za-z0-9_.:-]{1,100}$/;

/**
 * A message on `media-jobs` (libs/contracts worker.yaml, `MediaJob`): the job's id (mediaJob:<id>,
 * which the worker answers on), its kind and Bunny video, Bunny's event id, and the trace id of
 * the request that queued it.
 */
export interface MediaJob {
  jobId: string;
  kind: 'check' | 'render' | 'transcribe';
  videoId: string;
  /** Bunny's event id, the same on every redelivery; for the logs. */
  eventId?: string;
  /**
   * The queuing request's trace id (its `ref` without dashes; LG-11 A, Joel 30 Nov 2026), so the
   * worker's job event and spans join that request's timeline. Dapr drops message attributes.
   */
  traceId?: string;
}

/**
 * Puts a job on its topic ({@link routedJobs}: transcribe jobs on `transcribe-jobs`, every other
 * kind on `media-jobs`); resolves once Pub/Sub has it. `orderingKey`: the story's id, so a
 * story's jobs reach the worker in the order they were queued (the later "publish" jobs share the
 * key; Joel, 2026-11-06, video-bundle-rethink part A). A fake stands in for it in tests.
 */
export interface MediaJobs {
  publish(job: MediaJob, orderingKey: string): Promise<void>;
}
export const MEDIA_JOBS = Symbol('MEDIA_JOBS');

const errorName = (err: unknown) => (err instanceof Error ? err.name : 'error');

/**
 * Sends a story's open jobs that haven't been sent yet. The database writes them itself when a
 * person submits a video or audio story (the check before it can be approved) or changes an
 * audio story's picture (a new picture video): Joel, 2026-11-07, audio-picture-video.html and
 * media-job-table.html. Runs on api-user's own login after the person's write; never throws,
 * as a job that couldn't be sent stays in the table for the 18:00 resend.
 */
export async function sendStoryJobs(
  db: Surreal,
  jobs: MediaJobs | null,
  story: string,
): Promise<void> {
  if (!jobs) return;
  try {
    for (const j of await unsentStoryJobs(db, story)) {
      await jobs.publish(
        { jobId: j.job, kind: j.kind, videoId: j.video, ...traceIdField() },
        story,
      );
      await markJobSent(db, j.job);
    }
  } catch (err) {
    // The 18:00 resend sends them.
    note(
      { story: { id: story }, media_job: { send_failed: errorName(err) } },
      { severity: 'WARNING', message: "Couldn't send a story's media jobs" },
    );
  }
}

/** What the webhook needs, or null with it off (it then answers 503 and Bunny retries). */
export interface BunnyWebhookConfig {
  libraryId: number;
  readonlyKey: () => Promise<string>;
}
export const BUNNY_WEBHOOK_CONFIG = Symbol('BUNNY_WEBHOOK_CONFIG');

/** How long the read-only key read from Secret Manager is used before it is read again. */
const SECRET_MAX_AGE_MS = 5 * 60_000;
const PUBLISH_TIMEOUT_MS = 10_000;

@NoRoleRequired(
  'Bunny’s webhooks are signed with the library’s read-only key, not a person’s token',
)
@Controller('v1/webhooks/bunny')
export class BunnyWebhookController {
  constructor(
    @Inject(BUNNY_WEBHOOK_CONFIG)
    private readonly config: BunnyWebhookConfig | null,
    @Inject(MEDIA_JOBS) private readonly jobs: MediaJobs | null,
    @Inject(SURREAL) private readonly db: Surreal,
    @Inject(BUNNY_CAPTIONS) private readonly captions: BunnyCaptions | null,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async bunnyWebhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-bunnystream-signature') signature?: string,
    @Headers('x-bunnystream-signature-version') version?: string,
    @Headers('x-bunnystream-signature-algorithm') algorithm?: string,
  ): Promise<void> {
    if (!this.config || !this.jobs) {
      throw new ServiceUnavailableException('Bunny webhooks are off');
    }
    if (!req.rawBody)
      throw new Error('The raw body is missing (rawBody: true)');
    const key = await this.readonlyKey(this.config);
    verified(key, { signature, version, algorithm }, req.rawBody);
    const notice = noticeOf(
      req.body as Record<string, unknown> | null,
      this.config.libraryId,
    );
    if (!notice) return;
    if ('uploadedAt' in notice) await this.takeNewUpload(this.jobs, notice);
    else await this.queueCheck(this.jobs, notice);
  }

  /** The library's read-only key; 503 (Bunny retries) while it can't be read. */
  private async readonlyKey(config: BunnyWebhookConfig): Promise<string> {
    try {
      const key = (await config.readonlyKey()).trim();
      if (key.length < 16) throw new Error('EmptyKey');
      return key;
    } catch (err) {
      // No version yet, or Secret Manager unreachable: Bunny retries for about 4 hours.
      currentEvent()?.set({
        error: {
          type: 'WebhookKeyUnreadable',
          code:
            err instanceof Error && err.message === 'EmptyKey'
              ? 'empty'
              : errorName(err),
        },
      });
      throw new ServiceUnavailableException('Bunny webhooks are off');
    }
  }

  /**
   * Writes the check job down, sends it and records the send; 503 (Bunny retries) when the
   * database or Pub/Sub can't take it.
   */
  private async queueCheck(
    jobs: MediaJobs,
    { videoId, eventId, reason }: BunnyNotice,
  ): Promise<void> {
    try {
      // Written down first, on api-user's own login: the check job for the file this video
      // is (storyFile:<video id>), or the reason added to its open one.
      const queued = await queueCheckJob(this.db, videoId, reason);
      if (!queued) {
        // No file row names this video (another upload, or one long gone), or its waiting story's
        // file has used its nightly retries (Part 1a: the database opens no new job, so
        // "a problem on our side" stays): nothing to check.
        currentEvent()?.set({
          upload: { video_id: videoId },
          media_job: { dropped: true },
        });
        return;
      }
      const job: MediaJob = {
        jobId: queued.job,
        kind: 'check',
        videoId,
        ...(eventId !== undefined ? { eventId } : {}),
        ...traceIdField(),
      };
      // In order per story: the story's id is the ordering key.
      await jobs.publish(job, queued.story);
      await markJobSent(this.db, queued.job);
    } catch (err) {
      throw queueUnavailable(videoId, err);
    }
  }

  /**
   * A finished upload: an older upload's words go ({@link newUpload}), and the transcribe job is
   * sent if Bunny has already finished the new one (its "finished" notice came first). Otherwise
   * the answer to that notice's check sends it. 503 (Bunny retries) when the database or Pub/Sub
   * can't take it: a retry finds the job still unsent.
   */
  private async takeNewUpload(
    jobs: MediaJobs,
    { videoId, eventId, uploadedAt }: UploadNotice,
  ): Promise<void> {
    try {
      const upload = await newUpload(this.db, videoId, uploadedAt);
      if (upload.redone) {
        currentEvent()?.set({
          upload: { video_id: videoId },
          media_job: { transcript_redone: true },
        });
        // A published story's old captions (REQ-TRN-022), before the send: a retry after a failed
        // send finds nothing redone. Never throws: the nightly run repairs a failure.
        await syncVideoCaptions(this.db, this.captions, videoId, 'transcript');
      }
      if (!upload.job) return;
      const { job, story } = upload.job;
      await jobs.publish(
        {
          jobId: job,
          kind: 'transcribe',
          videoId,
          ...(eventId !== undefined ? { eventId } : {}),
          ...traceIdField(),
        },
        story,
      );
      await markJobSent(this.db, job);
    } catch (err) {
      throw queueUnavailable(videoId, err);
    }
  }
}

/** The 503 for a job the database or Pub/Sub couldn't take, recorded on the request's event. */
function queueUnavailable(videoId: string, err: unknown) {
  currentEvent()?.set({
    upload: { video_id: videoId },
    error: { type: 'MediaQueueUnavailable', code: errorName(err) },
  });
  return new ServiceUnavailableException('The media queue is unavailable');
}

/** Checks Bunny's signature; a refused one is a 401, which Bunny doesn't retry. */
function verified(
  key: string,
  headers: BunnySignatureHeaders,
  body: Buffer,
): void {
  try {
    verifyBunnySignature(key, headers, body);
  } catch (err) {
    if (!(err instanceof BunnyWebhookVerificationError)) throw err;
    currentEvent()?.set({
      error: { type: 'WebhookRefused', message: err.message },
    });
    throw new UnauthorizedException({
      code: 'invalid_signature',
      message: 'The webhook signature was refused',
    });
  }
}

/** A notice we act on, about one of our library's videos. */
interface VideoNotice {
  videoId: string;
  /** Bunny's event id, when it is one we can log. */
  eventId: string | undefined;
}
/** A status we have a check job's reason for. */
interface BunnyNotice extends VideoNotice {
  reason: string;
}
/** A finished upload, and when it finished. */
interface UploadNotice extends VideoNotice {
  uploadedAt: string;
}

/**
 * The notice in a signed body, or undefined for anything we don't act on (other statuses, live
 * streams, a body we can't read), which is acknowledged and dropped. Signed by our library's
 * key, so it is our library's; checked anyway.
 */
function noticeOf(
  event: Record<string, unknown> | null,
  libraryId: number,
): BunnyNotice | UploadNotice | undefined {
  if (
    !event ||
    event['IsLiveStreamWebhook'] === true ||
    event['VideoLibraryId'] !== libraryId ||
    typeof event['VideoGuid'] !== 'string' ||
    !VIDEO_ID.test(event['VideoGuid'])
  ) {
    return undefined;
  }
  const eventId = event['EventId'];
  const video: VideoNotice = {
    videoId: event['VideoGuid'],
    eventId:
      typeof eventId === 'string' && EVENT_ID.test(eventId)
        ? eventId
        : undefined,
  };
  const reason = REASONS.get(event['Status']);
  if (reason) return { ...video, reason };
  return event['Status'] === UPLOAD_FINISHED
    ? uploadNotice(video, event['Timestamp'])
    : undefined;
}

/**
 * A finished upload's notice. Without a time it can't be told from a late or repeated one, which
 * must never take a good transcript away, so it is dropped with a WARNING.
 */
function uploadNotice(
  video: VideoNotice,
  timestamp: unknown,
): UploadNotice | undefined {
  if (
    typeof timestamp === 'string' &&
    TIMESTAMP.test(timestamp) &&
    !Number.isNaN(Date.parse(timestamp))
  ) {
    return { ...video, uploadedAt: timestamp };
  }
  note(
    { upload: { video_id: video.videoId }, media_job: { dropped: true } },
    {
      severity: 'WARNING',
      message: 'Bunny’s notice of a finished upload has no time we can read',
    },
  );
  return undefined;
}

type Env = Record<string, string | undefined>;
const LIBRARY = /^[0-9]{1,12}$/;
const NAME = /^[A-Za-z0-9_-]{1,255}$/;

/** The webhook's settings from the environment, or null if any is missing (webhook off). */
export function bunnyWebhookConfig(
  secrets: Pick<SecretsService, 'get'>,
  env: Env = process.env,
): BunnyWebhookConfig | null {
  const library = env['BUNNY_STREAM_LIBRARY_ID'];
  const secret = env['BUNNY_STREAM_READONLY_KEY_SECRET'];
  if (!library || !secret) return null;
  if (!LIBRARY.test(library) || !NAME.test(secret)) {
    throw new Error(
      'BUNNY_STREAM_LIBRARY_ID / BUNNY_STREAM_READONLY_KEY_SECRET are malformed',
    );
  }
  return {
    libraryId: Number(library),
    // Read when a webhook comes, and again once five minutes old, so a key added or rotated at
    // Bunny reaches every instance without a redeploy. Never logged.
    readonlyKey: () =>
      secrets.get(secret, 'latest', { maxAgeMs: SECRET_MAX_AGE_MS }),
  };
}

/**
 * Pub/Sub's London endpoint, with its port: without one the client dials
 * `europe-west2-pubsub.googleapis.com:undefined`, which gRPC can't resolve, so every publish
 * waited until our time cap (every Bunny "finished" answered 503 until 2026-12-01).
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
  job: MediaJob,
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
    // Bunny's retry publishes it again.
    topic.resumePublishing(orderingKey);
    throw err;
  }
}

/**
 * Sends each job on its kind's topic (TC9): a transcribe job on `transcribe`, which only workers
 * with transcription on pull, every other kind on `media`. With no transcribe topic set, a
 * transcribe job is never sent (it would reach workers with transcription off): the publish
 * fails, and the job waits in the table for the 18:00 resend.
 */
export function routedJobs(
  media: OrderedTopic,
  transcribe: OrderedTopic | null,
  ms = PUBLISH_TIMEOUT_MS,
): MediaJobs {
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
 * `media-jobs` and `transcribe-jobs` (TRANSCRIBE_JOBS_TOPIC) on Pub/Sub's London endpoint, or
 * null without MEDIA_JOBS_TOPIC (webhook off).
 */
export function mediaJobsFromEnv(env: Env = process.env): MediaJobs | null {
  const topic = env['MEDIA_JOBS_TOPIC'];
  const transcribeTopic = env['TRANSCRIBE_JOBS_TOPIC'];
  const project = env['GCP_PROJECT'];
  if (!topic || !project) return null;
  if (!NAME.test(topic)) throw new Error('MEDIA_JOBS_TOPIC is malformed');
  if (transcribeTopic && !NAME.test(transcribeTopic)) {
    throw new Error('TRANSCRIBE_JOBS_TOPIC is malformed');
  }
  // UK data: the London endpoint, so the message never leaves London (the topics' storage
  // policy enforces it in transit too).
  const pubsub = new PubSub({ projectId: project, apiEndpoint: LONDON_PUBSUB });
  const ordered = (name: string) =>
    pubsub.topic(name, { batching: { maxMessages: 1 }, messageOrdering: true });
  return routedJobs(
    ordered(topic),
    transcribeTopic ? ordered(transcribeTopic) : null,
  );
}

@Module({
  controllers: [BunnyWebhookController],
  providers: [
    {
      provide: BUNNY_WEBHOOK_CONFIG,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => bunnyWebhookConfig(secrets),
    },
    { provide: MEDIA_JOBS, useFactory: () => mediaJobsFromEnv() },
  ],
  // The stories routes send the jobs a person's submit or picture change wrote.
  exports: [MEDIA_JOBS],
})
export class BunnyWebhookModule {}
