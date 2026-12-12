import { MAX_TRIES } from '@heisreal/logging';
import { writeRetryLimit } from '@heisreal/logging/event';
import { VIDEO_ID, type CheckResult } from './bunny';
import type { Renderer } from './render';
import { type RenderSlot, renderJob } from './render-job';
import { JOB_ID, type SendBacks } from './send-backs';
import type { Transcriber } from './transcribe';
import { transcribeJob } from './transcribe-job';
import { isStatus, statusOf, type Writer } from './writer';

/**
 * One job from `media-jobs` (worker.yaml `MediaJob`, as api-user and housekeeping send it), and
 * what Dapr should do with its message once the worker is done (media-worker-final.html section
 * 1; worker.yaml "Media ready"):
 * - SUCCESS: mark it taken (Pub/Sub acks it): the writer saved the answer or ended the job.
 * - RETRY: leave it in the queue (Pub/Sub nacks it and redelivers it later, 10 seconds up to 10
 *   minutes apart): the writer couldn't be reached, or it says "try again later".
 * - DROP: mark it taken without doing anything: the job is gone (404, it went with its file), the
 *   writer refused to count a failure (400), the message isn't a job we can read, or the job's
 *   tries ran out here ({@link SendBacks}).
 */
export type Delivery = 'SUCCESS' | 'RETRY' | 'DROP';

const KIND = /^(check|render|transcribe)$/;
const EVENT_ID = /^[A-Za-z0-9_.:-]{1,100}$/;

/** One line of the worker's log: ids and short codes only, never personal data or keys. */
export interface LogEntry {
  job?: string;
  kind?: string;
  video?: string;
  event?: string;
  step: string;
  code?: string;
  status?: number | string;
  delivery: Delivery;
}

/** The message's ids that are well formed, each left out when it isn't. */
type JobIds = Pick<LogEntry, 'job' | 'kind' | 'video' | 'event'>;

/** What a step of the job logs; the job's ids are added to it. */
export type StepEntry = Omit<LogEntry, keyof JobIds>;

/** A job the worker can answer on: its id and its video's. */
export interface MediaJob {
  jobId: string;
  videoId: string;
}

/**
 * How a job ends: `done` logs the step and returns the message's delivery (after the retries
 * rule); `fail` first tells the writer the job failed with a short code ({@link failed}).
 */
export interface JobEnd {
  done(entry: StepEntry): Delivery;
  fail(code: string): Promise<Delivery>;
}

/**
 * A RETRY that is waiting, not trouble: it doesn't count towards the job's tries. On a "failed"
 * answer the writer's `retry: true` is the same whether Bunny doesn't agree yet (waiting) or a
 * call to Bunny failed (counted by the writer, whose own MAX_FAILURES still ends the job at the
 * third): the reply can't tell them apart, so this count leaves both out (an API change otherwise).
 */
const isWaiting = (entry: Omit<LogEntry, 'delivery'>) =>
  entry.step === 'busy' || entry.code === 'not_yet';

export interface JobDeps {
  /** Asks Bunny about the video now (bunny.ts checkAnswer). */
  check(videoId: string): Promise<CheckResult>;
  /** Makes and uploads a picture video (render.ts). */
  renderer: Renderer;
  /** Taken before a render asks for its pass, given back when it ends. */
  renderSlot: RenderSlot;
  /**
   * Reads a file's sound and recognises its speech (transcribe.ts), or null on a worker with
   * transcription off (TRANSCRIBE_ENABLED, TC9): it neither asks for transcribe jobs nor does one.
   */
  transcriber: Transcriber | null;
  /** One transcription at a time, like renders (render-job.ts RenderSlot). */
  transcribeSlot: RenderSlot;
  /** How many times each job went back to the queue for trouble. */
  sendBacks: SendBacks;
  writer: Writer;
  log(entry: LogEntry): void;
}

export async function handleJob(
  message: unknown,
  deps: JobDeps,
): Promise<Delivery> {
  const ids = readIds(message);
  const done = (entry: StepEntry): Delivery => {
    const delivery = ids.job
      ? afterSendBacks(ids.job, entry, deps.sendBacks)
      : entry.delivery;
    deps.log({ ...ids, ...entry, delivery });
    return delivery;
  };

  // Not a job we can answer on (every call to the writer names the job's video, Joel,
  // 2026-11-08): acknowledged and logged (the table still has any real job, and the 18:00 resend
  // sends it again).
  if (!ids.job || !ids.kind || !ids.video) {
    return done({ step: 'unreadable', delivery: 'DROP' });
  }
  // Another copy of a job whose tries just ran out ({@link SendBacks}): marked taken unworked.
  if (deps.sendBacks.spent(ids.job)) {
    return done({ step: 'spent', delivery: 'DROP' });
  }
  const job = { jobId: ids.job, videoId: ids.video };
  const end: JobEnd = { done, fail: (code) => failed(job, code, deps, done) };
  if (ids.kind === 'render') return renderJob(job, deps, end);
  if (ids.kind === 'transcribe') return transcribeJob(job, deps, end);
  return checkJob(job, deps, end);
}

function readIds(message: unknown): JobIds {
  const m =
    message && typeof message === 'object' && !Array.isArray(message)
      ? (message as Record<string, unknown>)
      : {};
  const job = matching(m['jobId'], JOB_ID);
  const kind = matching(m['kind'], KIND);
  const video = matching(m['videoId'], VIDEO_ID);
  const event = matching(m['eventId'], EVENT_ID);
  return {
    ...(job ? { job } : {}),
    ...(kind ? { kind } : {}),
    ...(video ? { video } : {}),
    ...(event ? { event } : {}),
  };
}

const matching = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;

/**
 * The retries rule ({@link SendBacks}): a RETRY for trouble counts one of the job's tries, and at
 * the last the message is marked taken (DROP) instead; a job leaving the queue is forgotten.
 */
function afterSendBacks(
  job: string,
  entry: StepEntry,
  sendBacks: SendBacks,
): Delivery {
  let delivery = entry.delivery;
  if (delivery === 'RETRY' && !isWaiting(entry)) {
    const tries = sendBacks.failed(job);
    if (tries >= MAX_TRIES) {
      delivery = 'DROP';
      sendBacks.spend(job);
      writeRetryLimit({
        what: 'media_job_delivery',
        id: job,
        tries,
        then: 'nightly_cleanup',
      });
    }
  }
  if (delivery !== 'RETRY') sendBacks.forget(job);
  return delivery;
}

/** A check job: ask Bunny about the video, and give the writer the answer. */
async function checkJob(
  job: MediaJob,
  deps: JobDeps,
  end: JobEnd,
): Promise<Delivery> {
  let result: CheckResult;
  try {
    result = await deps.check(job.videoId);
  } catch {
    // Our own bug: counted like any other failure, so the job gives up after 3 instead of coming
    // back for good (Joel, 2026-11-08).
    return end.fail('worker_error');
  }
  if ('failure' in result) return end.fail(result.failure);

  const reply = await deps.writer({
    route: 'answer',
    jobId: job.jobId,
    body: { videoId: job.videoId, ...result.answer },
  });
  if (isStatus(reply, 200)) {
    const body = reply.body as { outcome?: unknown; retry?: unknown } | null;
    // A video's picture isn't settled at Bunny yet (Bunny wouldn't take it, or another delivery
    // may be mid-way): the job is still open, and nothing was counted as a failure.
    if (typeof body?.retry === 'boolean') {
      return end.done({
        step: 'answered',
        code: 'not_yet',
        delivery: body.retry ? 'RETRY' : 'SUCCESS',
      });
    }
    const outcome = body?.outcome;
    return end.done({
      step: 'answered',
      code: `${result.answer.outcome}:${typeof outcome === 'string' ? outcome : '?'}`,
      delivery: 'SUCCESS',
    });
  }
  if (isStatus(reply, 404)) {
    return end.done({ step: 'answered', status: 404, delivery: 'DROP' });
  }
  // The writer refused the answer itself (malformed, or not the job's video): counted as a
  // failure, so the job gives up after 3 instead of looping (Joel, 2026-11-08).
  if (isStatus(reply, 400)) return end.fail('answer_rejected');
  return end.done({
    step: 'answered',
    status: statusOf(reply),
    delivery: 'RETRY',
  });
}

/**
 * Tells the writer the job failed; its reply decides: give up (ack) or try again (nack). A refusal
 * (400) can't be counted, so the job is marked taken and logged rather than sent round for good.
 */
async function failed(
  job: MediaJob,
  code: string,
  deps: JobDeps,
  done: JobEnd['done'],
): Promise<Delivery> {
  const reply = await deps.writer({
    route: 'failed',
    jobId: job.jobId,
    body: { videoId: job.videoId, code },
  });
  if (isStatus(reply, 200)) {
    const retry = (reply.body as { retry?: unknown } | null)?.retry;
    return done({
      step: 'failed',
      code,
      delivery: retry === false ? 'SUCCESS' : 'RETRY',
    });
  }
  if (isStatus(reply, 404) || isStatus(reply, 400)) {
    return done({
      step: 'failed',
      code,
      status: statusOf(reply),
      delivery: 'DROP',
    });
  }
  return done({
    step: 'failed',
    code,
    status: statusOf(reply),
    delivery: 'RETRY',
  });
}
