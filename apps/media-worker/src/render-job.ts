import { VIDEO_ID } from './bunny';
import type { RenderPass } from './render';
import type { Delivery, JobDeps, JobEnd, MediaJob, StepEntry } from './worker';
import { isStatus, statusOf, type WriterReply } from './writer';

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

/** A step ended the job here, with this delivery. */
export type Ended = { delivery: Delivery };

/**
 * A render job (audio-picture-video.html: a new picture video for an audio story, made with a
 * one-hour upload pass): take the render slot, ask the writer for the pass, ask it for a link to
 * the sound just before downloading it, make and upload the picture video, tell the writer it's
 * done. With the slot taken by another render, the job goes back to the queue before anything is
 * asked (its pass and picture link are fresh when its render starts). The writer may answer that
 * no picture video is needed (the job's outcome): the job is then taken. A step that fails counts
 * as the job's failure, and a retry gets a pass for the same new video (the writer's madeFile).
 */
export async function renderJob(
  job: MediaJob,
  deps: JobDeps,
  end: JobEnd,
): Promise<Delivery> {
  const giveBack = deps.renderSlot.take();
  if (!giveBack) return end.done({ step: 'busy', delivery: 'RETRY' });
  try {
    return await renderInSlot(job, deps, end);
  } finally {
    giveBack();
  }
}

async function renderInSlot(
  job: MediaJob,
  deps: JobDeps,
  end: JobEnd,
): Promise<Delivery> {
  const pass = await askPass(job, deps, end);
  if ('delivery' in pass) return pass.delivery;

  // Each MP4 copy's link is asked for just before its download, and used once.
  let stopped: Delivery | undefined;
  const soundLinks = async (height: number): Promise<string | null> => {
    const link = await askSoundLink(job, height, deps, end);
    if (typeof link === 'string') return link;
    stopped = link.delivery;
    return null;
  };

  let result;
  try {
    result = await deps.renderer.render(job.videoId, pass, soundLinks);
  } catch {
    return end.fail('worker_error');
  }
  if ('stopped' in result) {
    return stopped ?? end.done({ step: 'sound', delivery: 'RETRY' });
  }
  if ('failure' in result) return end.fail(result.failure);
  return tellRendered(job, pass, result.sizeBytes, deps, end);
}

/** The writer's upload pass for the job's new video, or how the job ended instead. */
async function askPass(
  job: MediaJob,
  deps: JobDeps,
  end: JobEnd,
): Promise<RenderPass | Ended> {
  const reply = await deps.writer({
    route: 'upload-pass',
    jobId: job.jobId,
    body: { videoId: job.videoId },
  });
  const read = await readStepReply(
    reply,
    'pass',
    'render',
    'pass_rejected',
    end,
  );
  if ('delivery' in read) return read;
  return readPass(read.body) ?? { delivery: await end.fail('pass_malformed') };
}

/**
 * The writer's link to the job's `height`p sound, or how the job ended instead. A transcribe job
 * reads its sound the same way (transcribe-job.ts).
 */
export async function askSoundLink(
  job: MediaJob,
  height: number,
  deps: JobDeps,
  end: JobEnd,
): Promise<string | Ended> {
  const reply = await deps.writer({
    route: 'sound-link',
    jobId: job.jobId,
    body: { videoId: job.videoId, height },
  });
  const read = await readStepReply(
    reply,
    'sound',
    'sound',
    'sound_rejected',
    end,
  );
  if ('delivery' in read) return read;
  const url = read.body['url'];
  if (!isSoundLink(url, job.videoId, height)) {
    return { delivery: await end.fail('sound_malformed') };
  }
  return url;
}

/**
 * The writer's reply to a step that hands the render something (the pass, a sound link): its body
 * when the outcome is `wanted`, otherwise how the job ends. 404: the job is gone (DROP). 400: the
 * writer refused the call (`rejected`, counted as the job's failure). No reply or another status:
 * RETRY. A "failed" answer (Bunny wouldn't help; the writer counted the job's failure): its
 * `retry` decides. Any other outcome (the job ended at the writer): taken.
 */
async function readStepReply(
  reply: WriterReply,
  step: 'pass' | 'sound',
  wanted: string,
  rejected: string,
  end: JobEnd,
): Promise<{ body: Record<string, unknown> } | Ended> {
  if (isStatus(reply, 404)) {
    return { delivery: end.done({ step, status: 404, delivery: 'DROP' }) };
  }
  if (isStatus(reply, 400)) return { delivery: await end.fail(rejected) };
  if (!isStatus(reply, 200)) {
    return {
      delivery: end.done({ step, status: statusOf(reply), delivery: 'RETRY' }),
    };
  }
  const body = reply.body as Record<string, unknown> | null;
  const retry = body?.['retry'];
  if (typeof retry === 'boolean') {
    const entry: StepEntry = {
      step,
      code: 'failed',
      delivery: retry ? 'RETRY' : 'SUCCESS',
    };
    return { delivery: end.done(entry) };
  }
  const outcome = body?.['outcome'];
  if (!body || outcome !== wanted) {
    return {
      delivery: end.done({
        step,
        code: typeof outcome === 'string' ? outcome : '?',
        delivery: 'SUCCESS',
      }),
    };
  }
  return { body };
}

/** Tells the writer the picture video is up; its reply decides the job's delivery. */
async function tellRendered(
  job: MediaJob,
  pass: RenderPass,
  sizeBytes: number,
  deps: JobDeps,
  end: JobEnd,
): Promise<Delivery> {
  const reply = await deps.writer({
    route: 'rendered',
    jobId: job.jobId,
    body: {
      videoId: job.videoId,
      renderVideoId: pass.renderVideoId,
      picture: pass.picture,
      sizeBytes,
    },
  });
  if (isStatus(reply, 200)) {
    const outcome = (reply.body as { outcome?: unknown } | null)?.outcome;
    return end.done({
      step: 'rendered',
      code: typeof outcome === 'string' ? outcome : '?',
      delivery: 'SUCCESS',
    });
  }
  if (isStatus(reply, 404)) {
    return end.done({ step: 'rendered', status: 404, delivery: 'DROP' });
  }
  if (isStatus(reply, 400)) return end.fail('answer_rejected');
  return end.done({
    step: 'rendered',
    status: statusOf(reply),
    delivery: 'RETRY',
  });
}

const BUNNY_TUS = 'https://video.bunnycdn.com/tusupload';
const PICTURE = /^stories\/[A-Za-z0-9_]{1,64}\/[0-9a-f]{32}\.webp$/;
const STORY_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The writer's pass, checked: only Bunny's upload address and one video. */
function readPass(b: Record<string, unknown>): RenderPass | null {
  const renderVideoId = b['renderVideoId'];
  const title = b['title'];
  const picture = b['picture'];
  const pictureUrl = b['pictureUrl'];
  if (
    typeof renderVideoId !== 'string' ||
    !VIDEO_ID.test(renderVideoId) ||
    typeof title !== 'string' ||
    !STORY_ID.test(title) ||
    !isPassPicture(picture, pictureUrl)
  ) {
    return null;
  }
  const upload = readUpload(b['upload'], renderVideoId);
  if (!upload) return null;
  return {
    renderVideoId,
    title,
    upload,
    picture: picture as string | null,
    pictureUrl: pictureUrl as string | null,
  };
}

/** The pass's upload: Bunny's TUS address, with headers for exactly `videoId`. */
function readUpload(
  value: unknown,
  videoId: string,
): RenderPass['upload'] | null {
  const upload = value as Record<string, unknown> | null | undefined;
  const headers = upload?.['headers'] as Record<string, unknown> | undefined;
  const expiresAt = upload?.['expiresAt'];
  if (
    upload?.['uploadUrl'] !== BUNNY_TUS ||
    typeof expiresAt !== 'string' ||
    !headers ||
    headers['VideoId'] !== videoId ||
    !Object.values(headers).every((v) => typeof v === 'string')
  ) {
    return null;
  }
  return {
    uploadUrl: BUNNY_TUS,
    headers: headers as Record<string, string>,
    expiresAt,
  };
}

/** The story's picture and its https link, or no picture and no link. */
function isPassPicture(picture: unknown, pictureUrl: unknown): boolean {
  if (picture === null) return pictureUrl === null;
  return (
    typeof picture === 'string' &&
    PICTURE.test(picture) &&
    typeof pictureUrl === 'string' &&
    pictureUrl.startsWith('https://')
  );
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
