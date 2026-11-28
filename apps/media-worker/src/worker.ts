import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MAX_TRIES } from '@heisreal/logging';
import { writeRetryLimit } from '@heisreal/logging/event';
import { VIDEO_ID, type CheckResult } from './bunny';
import type { RenderPass, Renderer } from './render';
import type { Writer, WriterReply } from './writer';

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

/** mediaJob:<ulid>, the job's id the writer answers on (fn::media::queue_job). */
const JOB_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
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

/**
 * The worker's one render at a time (Codex review of PR 201, round 2): each render holds a story's
 * sound and picture and an ffmpeg, and Joel's machine is shared. A render job that finds it taken
 * isn't queued here: it goes back to Pub/Sub (RETRY), which redelivers it 10 seconds to 10
 * minutes later. So no render waits on the machine holding a pass that is getting older, and no
 * waiting render holds one of the delivery slots check jobs need.
 */
export class RenderSlot {
  private taken = false;

  /** The slot and how to give it back, or null if a render is running. */
  take(): (() => void) | null {
    if (this.taken) return null;
    this.taken = true;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.taken = false;
    };
  }
}

/**
 * The retries rule for a job sent back to the queue (Joel, 2026-11-27: "count real failures
 * towards the same 3, then the nightly clean-up picks it up; do not count 'the worker is busy'").
 * Every delivery of a job that ends in RETRY for trouble counts here: the writer or the database
 * behind it couldn't be reached or answered 5xx (a restart), Google refused the worker's sign-in,
 * or the writer counted a failure. Not counted: waiting in line (another render holds the slot)
 * and the writer's "not yet" (Bunny hasn't settled a video's picture, or doesn't agree yet that a
 * video failed), which pass by themselves. At the third, the message is marked taken (DROP)
 * instead: the job stays open in the table, the 18:00 resend sends it again (at most three
 * evenings), and the shared ERROR line says so. The writer's own count (MAX_FAILURES) ends the job
 * as gave_up before this when every failure was counted there.
 *
 * A job whose tries ran out is remembered until a few minutes before the next 18:00 London-time
 * resend ({@link resendSuppressedUntil}), and any other copy of it the queue holds (a second send
 * of the same job) is marked taken at once instead of starting again from nought. The message
 * carries nothing that tells the 18:00 resend apart from such a copy, so the memory is by the
 * clock: it always ends before the next evening's resend, which is therefore always tried.
 *
 * Kept on this machine, not in the database (the job table can't be written while the database is
 * away): in memory, and in a small file ({@link sendBacksFile}) written at each change, so a worker
 * restart keeps both the counts and the spent jobs. Without the file (none given, or it can't be
 * read or written) the memory still works and a restart starts every count again, so a job may get
 * a few more tries, never fewer. At most {@link SendBacks.MAX_JOBS} jobs of each are remembered,
 * the oldest dropped.
 */
export class SendBacks {
  static readonly MAX_JOBS = 5000;
  private readonly counts = new Map<string, number>();
  /** Jobs whose tries ran out, and until when other copies are marked taken. */
  private readonly spentUntil = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly store?: SendBacksStore,
  ) {
    let saved: SendBacksSnapshot | null | undefined;
    try {
      saved = store?.load();
    } catch {
      return;
    }
    if (!saved || typeof saved !== 'object') return;
    const at = this.now();
    for (const [job, n] of savedEntries(saved.counts)) {
      if (Number.isInteger(n) && n > 0) this.counts.set(job, n);
    }
    for (const [job, until] of savedEntries(saved.spentUntil)) {
      if (until > at) this.spentUntil.set(job, until);
    }
  }

  /** Counts one try of `job` that ended in trouble; how many it has had. */
  failed(job: string): number {
    const n = (this.counts.get(job) ?? 0) + 1;
    this.counts.delete(job);
    this.counts.set(job, n);
    trim(this.counts);
    this.save();
    return n;
  }

  /** The job left the queue: forget its count. */
  forget(job: string): void {
    if (this.counts.delete(job)) this.save();
  }

  /** `job`'s tries ran out now. */
  spend(job: string): void {
    this.counts.delete(job);
    this.spentUntil.delete(job);
    this.spentUntil.set(job, resendSuppressedUntil(this.now()));
    trim(this.spentUntil);
    this.save();
  }

  /** Whether `job`'s tries ran out since the last evening resend began. */
  spent(job: string): boolean {
    const until = this.spentUntil.get(job);
    if (until === undefined) return false;
    if (this.now() < until) return true;
    this.spentUntil.delete(job);
    this.save();
    return false;
  }

  private save(): void {
    this.store?.save({
      counts: [...this.counts],
      spentUntil: [...this.spentUntil],
    });
  }
}

/**
 * A saved collection's well-formed entries ([job id, finite number]), at most the newest
 * {@link SendBacks.MAX_JOBS} (a Map saves oldest first). Anything else in the file (a
 * hand-edited or half-written one) is ignored, so it never stops the worker starting.
 */
function savedEntries(value: unknown): [string, number][] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-SendBacks.MAX_JOBS)
    .filter(
      (e): e is [string, number] =>
        Array.isArray(e) &&
        e.length === 2 &&
        typeof e[0] === 'string' &&
        JOB_ID.test(e[0]) &&
        typeof e[1] === 'number' &&
        Number.isFinite(e[1]),
    );
}

/** Drops the oldest entries past {@link SendBacks.MAX_JOBS}. */
function trim(map: Map<string, number>): void {
  while (map.size > SendBacks.MAX_JOBS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

/** What {@link SendBacks} keeps across a restart: job ids (ULIDs) and numbers only. */
export interface SendBacksSnapshot {
  counts?: [string, number][];
  spentUntil?: [string, number][];
}

export interface SendBacksStore {
  /** The last snapshot saved, or null. */
  load(): SendBacksSnapshot | null;
  save(snapshot: SendBacksSnapshot): void;
}

/**
 * The snapshot in one file (0600), replaced whole at each change (a temporary name, then a
 * rename). Changes come only when a job goes back to the queue for trouble or leaves it after
 * that, so writes are rare. A file that can't be read is treated as none; a failed write is
 * skipped: the worker never fails or slows a job over it.
 */
export function sendBacksFile(path: string): SendBacksStore {
  return {
    load() {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
        return parsed && typeof parsed === 'object'
          ? (parsed as SendBacksSnapshot)
          : null;
      } catch {
        return null;
      }
    },
    save(snapshot) {
      const tmp = `${path}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
        renameSync(tmp, path);
      } catch {
        // Memory still holds it; only a restart before the next good write forgets.
      }
    },
  };
}

/**
 * The evening media resend's hour, London time (housekeeping.tf, `media_resend_schedule`
 * "0 18 * * *" in Europe/London). Change both together.
 */
const RESEND_HOUR_LONDON = 18;
/** How long before the resend's hour a spent job's memory ends, so a slightly early run is tried. */
const RESEND_MARGIN_MS = 5 * 60 * 1000;

const londonParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

/** London's wall-clock time at `ms`, read as if it were UTC (so the difference is the offset). */
function londonWallClock(ms: number): number {
  const p = Object.fromEntries(
    londonParts.formatToParts(ms).map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * When a job spent at `at` stops being marked taken: a few minutes before the first 18:00 London
 * time after `at`. Spent at 17:00, the 18:00 resend is tried; spent at 18:05 (during that
 * evening's resend), copies are dropped until just before the next day's. 18:00 never falls in a
 * clock change (those are at 01:00 UTC), so the offset read at that day's 18:00 is exact.
 */
export function resendSuppressedUntil(at: number): number {
  const wall = new Date(londonWallClock(at));
  for (let day = 0; ; day++) {
    const wallEvening = Date.UTC(
      wall.getUTCFullYear(),
      wall.getUTCMonth(),
      wall.getUTCDate() + day,
      RESEND_HOUR_LONDON,
    );
    // Shift by London's offset at (about) that evening to get the real instant.
    const evening = wallEvening - (londonWallClock(wallEvening) - wallEvening);
    if (evening > at) return evening - RESEND_MARGIN_MS;
  }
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
  /** How many times each job went back to the queue for trouble. */
  sendBacks: SendBacks;
  writer: Writer;
  log(entry: LogEntry): void;
}

export async function handleJob(
  message: unknown,
  deps: JobDeps,
): Promise<Delivery> {
  const m =
    message && typeof message === 'object' && !Array.isArray(message)
      ? (message as Record<string, unknown>)
      : {};
  const jobId = typeof m['jobId'] === 'string' ? m['jobId'] : '';
  const kind = typeof m['kind'] === 'string' ? m['kind'] : '';
  const ids = {
    ...(JOB_ID.test(jobId) ? { job: jobId } : {}),
    ...(kind === 'check' || kind === 'render' ? { kind } : {}),
    ...(typeof m['videoId'] === 'string' && VIDEO_ID.test(m['videoId'])
      ? { video: m['videoId'] }
      : {}),
    ...(typeof m['eventId'] === 'string' && EVENT_ID.test(m['eventId'])
      ? { event: m['eventId'] }
      : {}),
  };
  const done = (entry: Omit<LogEntry, keyof typeof ids>): Delivery => {
    let delivery = entry.delivery;
    if (ids.job && delivery === 'RETRY' && !isWaiting(entry)) {
      const tries = deps.sendBacks.failed(ids.job);
      if (tries >= MAX_TRIES) {
        delivery = 'DROP';
        deps.sendBacks.spend(ids.job);
        writeRetryLimit({
          what: 'media_job_delivery',
          id: ids.job,
          tries,
          then: 'nightly_cleanup',
        });
      }
    }
    if (ids.job && delivery !== 'RETRY') deps.sendBacks.forget(ids.job);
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
  const job = { jobId, videoId: ids.video };
  const fail = (code: string) => failed(job, code, deps, done);
  if (ids.kind === 'render') return render(job, deps, done, fail);

  let result: CheckResult;
  try {
    result = await deps.check(ids.video);
  } catch {
    // Our own bug: counted like any other failure, so the job gives up after 3 instead of coming
    // back for good (Joel, 2026-11-08).
    return fail('worker_error');
  }
  if ('failure' in result) return fail(result.failure);

  const reply = await deps.writer({
    route: 'answer',
    jobId,
    body: { videoId: ids.video, ...result.answer },
  });
  if (isStatus(reply, 200)) {
    const body = reply.body as { outcome?: unknown; retry?: unknown } | null;
    // A video's picture isn't settled at Bunny yet (Bunny wouldn't take it, or another delivery
    // may be mid-way): the job is still open, and nothing was counted as a failure.
    if (typeof body?.retry === 'boolean') {
      return done({
        step: 'answered',
        code: 'not_yet',
        delivery: body.retry ? 'RETRY' : 'SUCCESS',
      });
    }
    const outcome = body?.outcome;
    return done({
      step: 'answered',
      code: `${result.answer.outcome}:${typeof outcome === 'string' ? outcome : '?'}`,
      delivery: 'SUCCESS',
    });
  }
  if (isStatus(reply, 404)) {
    return done({ step: 'answered', status: 404, delivery: 'DROP' });
  }
  // The writer refused the answer itself (malformed, or not the job's video): counted as a
  // failure, so the job gives up after 3 instead of looping (Joel, 2026-11-08).
  if (isStatus(reply, 400)) return fail('answer_rejected');
  return done({ step: 'answered', status: statusOf(reply), delivery: 'RETRY' });
}

const BUNNY_TUS = 'https://video.bunnycdn.com/tusupload';
const PICTURE = /^stories\/[A-Za-z0-9_]{1,64}\/[0-9a-f]{32}\.webp$/;
const STORY_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The writer's pass, checked: only Bunny's upload address and one video. */
function readPass(body: unknown): RenderPass | null {
  const b = body as Record<string, unknown> | null;
  const upload = b?.['upload'] as Record<string, unknown> | undefined;
  const headers = upload?.['headers'] as Record<string, unknown> | undefined;
  const picture = b?.['picture'];
  const pictureUrl = b?.['pictureUrl'];
  if (
    !b ||
    typeof b['renderVideoId'] !== 'string' ||
    !VIDEO_ID.test(b['renderVideoId']) ||
    typeof b['title'] !== 'string' ||
    !STORY_ID.test(b['title']) ||
    upload?.['uploadUrl'] !== BUNNY_TUS ||
    typeof upload?.['expiresAt'] !== 'string' ||
    !headers ||
    headers['VideoId'] !== b['renderVideoId'] ||
    !Object.values(headers).every((v) => typeof v === 'string') ||
    !(
      picture === null ||
      (typeof picture === 'string' && PICTURE.test(picture))
    ) ||
    !(picture === null
      ? pictureUrl === null
      : typeof pictureUrl === 'string' && pictureUrl.startsWith('https://'))
  ) {
    return null;
  }
  return {
    renderVideoId: b['renderVideoId'],
    title: b['title'],
    upload: {
      uploadUrl: BUNNY_TUS,
      headers: headers as Record<string, string>,
      expiresAt: upload['expiresAt'] as string,
    },
    picture: picture as string | null,
    pictureUrl: pictureUrl as string | null,
  };
}

/**
 * A render job (audio-picture-video.html: a new picture video for an audio story, made with a one-hour upload pass): take the render slot, ask the
 * writer for the pass, ask it for a link to the sound just before downloading it, make and
 * upload the picture video, tell the writer it's done. With the slot
 * taken by another render, the job goes back to the queue before anything is asked (its pass and
 * picture link are fresh when its render starts). The writer may answer that no picture video is
 * needed (the job's outcome): the job is then taken. A step that fails counts as the job's
 * failure, and a retry gets a pass for the same new video (the writer's madeFile).
 */
async function render(
  job: { jobId: string; videoId: string },
  deps: JobDeps,
  done: (entry: LogEntry) => Delivery,
  fail: (code: string) => Promise<Delivery>,
): Promise<Delivery> {
  const giveBack = deps.renderSlot.take();
  if (!giveBack) return done({ step: 'busy', delivery: 'RETRY' });
  try {
    return await renderInSlot(job, deps, done, fail);
  } finally {
    giveBack();
  }
}

async function renderInSlot(
  job: { jobId: string; videoId: string },
  deps: JobDeps,
  done: (entry: LogEntry) => Delivery,
  fail: (code: string) => Promise<Delivery>,
): Promise<Delivery> {
  const passReply = await deps.writer({
    route: 'upload-pass',
    jobId: job.jobId,
    body: { videoId: job.videoId },
  });
  if (isStatus(passReply, 404)) {
    return done({ step: 'pass', status: 404, delivery: 'DROP' });
  }
  if (isStatus(passReply, 400)) return fail('pass_rejected');
  if (!isStatus(passReply, 200)) {
    return done({
      step: 'pass',
      status: statusOf(passReply),
      delivery: 'RETRY',
    });
  }
  const body = passReply.body as { outcome?: unknown; retry?: unknown } | null;
  // Bunny wouldn't make the video: the writer counted it as the job's failure.
  if (typeof body?.retry === 'boolean') {
    return done({
      step: 'pass',
      code: 'failed',
      delivery: body.retry ? 'RETRY' : 'SUCCESS',
    });
  }
  if (body?.outcome !== 'render') {
    return done({
      step: 'pass',
      code: typeof body?.outcome === 'string' ? body.outcome : '?',
      delivery: 'SUCCESS',
    });
  }
  const pass = readPass(passReply.body);
  if (!pass) return fail('pass_malformed');

  // Each MP4 copy's link is asked for just before its download, and used once.
  let stopped: Delivery | undefined;
  const soundLinks = async (height: number): Promise<string | null> => {
    const stop = (d: Delivery) => {
      stopped = d;
      return null;
    };
    const reply = await deps.writer({
      route: 'sound-link',
      jobId: job.jobId,
      body: { videoId: job.videoId, height },
    });
    if (isStatus(reply, 404)) {
      return stop(done({ step: 'sound', status: 404, delivery: 'DROP' }));
    }
    if (isStatus(reply, 400)) return stop(await fail('sound_rejected'));
    if (!isStatus(reply, 200)) {
      return stop(
        done({ step: 'sound', status: statusOf(reply), delivery: 'RETRY' }),
      );
    }
    const b = reply.body as {
      outcome?: unknown;
      retry?: unknown;
      url?: unknown;
    } | null;
    if (typeof b?.retry === 'boolean') {
      return stop(
        done({
          step: 'sound',
          code: 'failed',
          delivery: b.retry ? 'RETRY' : 'SUCCESS',
        }),
      );
    }
    if (b?.outcome !== 'sound') {
      return stop(
        done({
          step: 'sound',
          code: typeof b?.outcome === 'string' ? b.outcome : '?',
          delivery: 'SUCCESS',
        }),
      );
    }
    if (!isSoundLink(b.url, job.videoId, height)) {
      return stop(await fail('sound_malformed'));
    }
    return b.url;
  };

  let result;
  try {
    result = await deps.renderer.render(job.videoId, pass, soundLinks);
  } catch {
    return fail('worker_error');
  }
  if ('stopped' in result) {
    return stopped ?? done({ step: 'sound', delivery: 'RETRY' });
  }
  if ('failure' in result) return fail(result.failure);

  const reply = await deps.writer({
    route: 'rendered',
    jobId: job.jobId,
    body: {
      videoId: job.videoId,
      renderVideoId: pass.renderVideoId,
      picture: pass.picture,
      sizeBytes: result.sizeBytes,
    },
  });
  if (isStatus(reply, 200)) {
    const outcome = (reply.body as { outcome?: unknown } | null)?.outcome;
    return done({
      step: 'rendered',
      code: typeof outcome === 'string' ? outcome : '?',
      delivery: 'SUCCESS',
    });
  }
  if (isStatus(reply, 404)) {
    return done({ step: 'rendered', status: 404, delivery: 'DROP' });
  }
  if (isStatus(reply, 400)) return fail('answer_rejected');
  return done({ step: 'rendered', status: statusOf(reply), delivery: 'RETRY' });
}

/**
 * Tells the writer the job failed; its reply decides: give up (ack) or try again (nack). A refusal
 * (400) can't be counted, so the job is marked taken and logged rather than sent round for good.
 */
async function failed(
  job: { jobId: string; videoId: string },
  code: string,
  deps: JobDeps,
  done: (entry: LogEntry) => Delivery,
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

/** A link the writer signed for exactly this video's `height`p MP4 copy, over https. */
function isSoundLink(
  url: unknown,
  videoId: string,
  height: number,
): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      u.pathname === `/${videoId}/play_${height}p.mp4`
    );
  } catch {
    return false;
  }
}

function isStatus(
  reply: WriterReply,
  status: number,
): reply is { status: number; body: unknown } {
  return typeof reply === 'object' && reply.status === status;
}

const statusOf = (reply: WriterReply) =>
  typeof reply === 'object' ? reply.status : reply;
