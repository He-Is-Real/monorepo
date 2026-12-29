import { ServiceUnavailableException } from '@nestjs/common';
import { BunnyCallFailed, type WriterBunny } from './bunny';

/**
 * The picture Bunny shows for a person's video (TL2, Joel, 2026-12-29): set when the result writer
 * applies a ready answer for a story that has been sent, because Bunny keeps no picture that is
 * asked for before it has processed the video.
 * - Nothing is asked of Bunny when it still shows the very file recorded for the story's picture
 *   ({@link shownAlready}), or when there is no picture and it shows its untouched thumbnail
 *   ({@link untouched}, which is just recorded). Any other name is a picture nobody confirmed.
 * - Otherwise Bunny is told to show the story's picture, or its own frame if there is none, and the
 *   video is read back: the picture counts only once Bunny names a new thumbnail file.
 * - api-admin's approval compares the recorded file with what Bunny shows then, so a late change is
 *   refused, never published unseen.
 */

/** All of Bunny's calls for one picture: reading the video, setting it and reading it back. */
export const PICTURE_BUDGET_MS = 20_000;

/**
 * The thumbnail file Bunny names for a video nobody has set a picture for. Every picture set (ours,
 * or its frame put back) gets a new `thumbnail_<random>.jpg` instead.
 */
const BUNNY_UNTOUCHED = 'thumbnail.jpg';

/** The story's picture isn't the one Bunny was asked to show any more: nothing was written. */
export class PictureChanged extends Error {
  override name = 'PictureChanged';
}
/** A sent story's video can't be ready before its picture is recorded: nothing was written. */
export class PictureNotShown extends Error {
  override name = 'PictureNotShown';
}

/** The story's picture now, and what the video's row records (paths; none: null or undefined). */
export interface VideoPicture {
  wanted?: string | null;
  recordedOf?: string | null;
  recordedPath?: string | null;
}

/** What the write records: the picture (null: Bunny's own frame) and Bunny's file for it. */
export interface ShownPicture {
  picture: string | null;
  /** `<video id>/<file name>` */
  path: string;
}

/** Whether Bunny's thumbnail file `name` is the one recorded for the story's picture now. */
export function shownAlready(
  { wanted, recordedOf, recordedPath }: VideoPicture,
  video: string,
  name: string,
): boolean {
  return (
    (wanted ?? null) === (recordedOf ?? null) &&
    recordedPath === `${video}/${name}`
  );
}

/** What to record for a video that never had a picture and needs none, if `name` shows that. */
export function untouched(
  { wanted, recordedOf, recordedPath }: VideoPicture,
  video: string,
  name: string,
): ShownPicture | undefined {
  return !wanted && !recordedOf && !recordedPath && name === BUNNY_UNTOUCHED
    ? { picture: null, path: `${video}/${name}` }
    : undefined;
}

/**
 * Makes Bunny show the story's picture for `video` (or its own frame) and reads it back, all within
 * {@link PICTURE_BUDGET_MS}. Throws {@link BunnyCallFailed} for anything short of a new thumbnail
 * file; 503 with Bunny off.
 */
export async function showPicture(
  bunny: Pick<WriterBunny, 'thumbnailName' | 'setPicture'> | null,
  video: string,
  now: VideoPicture,
  budgetMs = PICTURE_BUDGET_MS,
): Promise<ShownPicture> {
  if (!bunny) throw new ServiceUnavailableException('Bunny is off');
  const picture = now.wanted ?? null;
  const giveUpAt = Date.now() + budgetMs;
  const name = await within(budgetMs, async (signal) => {
    const before = await bunny.thumbnailName(video, signal);
    // The worker's look was older than this one: Bunny shows the recorded picture after all.
    if (shownAlready(now, video, before)) return before;
    await bunny.setPicture(video, picture, giveUpAt, signal);
    const after = await bunny.thumbnailName(video, signal);
    if (after === before) throw new BunnyCallFailed('bunny_picture_not_shown');
    return after;
  });
  return { picture, path: `${video}/${name}` };
}

/** Runs `call` with a signal that aborts after `ms`, and gives up then even if it isn't heeded. */
async function within<T>(
  ms: number,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cutOff = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new BunnyCallFailed('bunny_unreachable'));
    }, ms);
  });
  try {
    return await Promise.race([call(abort.signal), cutOff]);
  } finally {
    clearTimeout(timer);
  }
}
