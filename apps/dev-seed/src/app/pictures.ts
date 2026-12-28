import { timedFetch } from '@heisreal/logging/event';
import {
  presignStorageUrl,
  type StorageZone,
} from '@heisreal/story-cards/upload-signing';
import type { StoryFixture } from './dataset';
import { type BunnyMedia, storyPicturePath } from './media';

const TIMEOUT_MS = 15_000;
const LINK_SECONDS = 60;

/**
 * Copies each dummy story's picture from `dev-seed/`, where a developer uploaded it once, to the
 * path a real upload gets, so moderating it runs the same checks. On every reset, because
 * whatever deletes a story also deletes its folder: an Admin's Delete at once, the nightly
 * housekeeping otherwise. Writes the same bytes to the same path each time.
 */
export const putPictures = (
  zone: StorageZone,
  stories: readonly StoryFixture[],
  media: BunnyMedia,
) => eachPicture(stories, media, (from, to) => copyPicture(zone, from, to));

/**
 * Copies again each picture that is no longer there: a folder's delete that was already under way
 * when the reset took the folder off the queue.
 */
export const putBackMissingPictures = (
  zone: StorageZone,
  stories: readonly StoryFixture[],
  media: BunnyMedia,
) =>
  eachPicture(stories, media, async (from, to) => {
    if ((await send(zone, 'GET', to)) === null)
      await copyPicture(zone, from, to);
  });

async function eachPicture(
  stories: readonly StoryFixture[],
  media: BunnyMedia,
  act: (from: string, to: string) => Promise<void>,
): Promise<void> {
  await Promise.all(
    stories.map(async ({ id, image }) => {
      if (!image) return;
      const from = media.images[image.file]?.path;
      if (!from) throw new Error(`${image.file} hasn't been uploaded`);
      await act(from, storyPicturePath(id, image.file));
    }),
  );
}

async function copyPicture(zone: StorageZone, from: string, to: string) {
  const picture = await send(zone, 'GET', from);
  if (!picture) throw new Error(`The images zone has no ${from}`);
  await send(zone, 'PUT', to, picture);
}

/**
 * One signed request to the zone: the answer's bytes, or null when a GET finds no such file. Its
 * error names the operation, the key and the kind of failure, never the signed link.
 */
async function send(
  zone: StorageZone,
  method: 'GET' | 'PUT',
  key: string,
  body?: ArrayBuffer,
): Promise<ArrayBuffer | null> {
  const headers = body && { 'content-type': 'image/webp' };
  let res: Response;
  let bytes: ArrayBuffer;
  try {
    res = await timedFetch('bunny')(
      presignStorageUrl(zone, {
        method,
        key,
        expiresIn: LINK_SECONDS,
        headers,
      }),
      {
        method,
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    bytes = await res.arrayBuffer();
  } catch (err) {
    throw new Error(
      `The images zone didn't answer ${method} ${key}: ${failure(err)}`,
    );
  }
  if (method === 'GET' && res.status === 404) return null;
  if (!res.ok)
    throw new Error(
      `The images zone answered ${res.status} to ${method} ${key}`,
    );
  return bytes;
}

/** `TimeoutError`, or fetch's `TypeError` with its cause's code (`ECONNREFUSED`): never a message. */
function failure(err: unknown): string {
  const { name, cause } = err as Error;
  const code = (cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? `${name} ${code}` : name;
}
