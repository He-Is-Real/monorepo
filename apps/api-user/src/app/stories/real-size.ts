import { setTimeout as sleep } from 'node:timers/promises';
import { MAX_TRIES } from '@heisreal/logging';
import { currentEvent, writeRetryLimit } from '@heisreal/logging/event';
import type { BunnyStream } from '@heisreal/story-cards/bunny-stream';
import { errorName, sizeUnavailable } from './upload-problems';

/**
 * How long one question may take (Bunny answers in 0.04 to 0.25 s), and the waits before the second
 * and third: asked several times at once, Bunny answers some calls with an empty 429 and no
 * Retry-After, and answers them a second or two later. A person waits at most 7.5 s here.
 */
const TRY_MS = 1_500;
const WAITS_MS = [1_000, 2_000].slice(0, MAX_TRIES - 1);

/**
 * The real size in bytes of the file Bunny holds for `videoId`. Bunny knows it once the file has
 * arrived, before processing it. No size after the last try, or a refusal: `503
 * uploads_unavailable`, never a pass. `format` names the file in the message. No second or third try
 * starts after `until` (ms since the epoch): the whole request shares it, its retries too.
 */
export async function realSize(
  bunny: BunnyStream,
  videoId: string,
  format: string,
  until: number,
): Promise<number> {
  for (let tries = 1; ; tries++) {
    let bytes: number | null;
    try {
      bytes = await bunny.originalBytes(videoId, TRY_MS);
    } catch (err) {
      currentEvent()?.set({
        upload: { video_id: videoId },
        error: { type: 'SizeCheckUnavailable', code: errorName(err) },
      });
      throw sizeUnavailable(format);
    }
    if (bytes !== null) return bytes;
    const wait = WAITS_MS[tries - 1] ?? 0;
    if (tries >= MAX_TRIES || Date.now() + wait >= until) {
      writeRetryLimit({
        what: 'file_size_at_bunny',
        id: videoId,
        tries,
        then: 'gave_up',
      });
      throw sizeUnavailable(format);
    }
    await sleep(wait);
  }
}
