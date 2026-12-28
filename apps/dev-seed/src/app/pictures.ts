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
export async function putPictures(
  zone: StorageZone,
  stories: readonly StoryFixture[],
  media: BunnyMedia,
): Promise<void> {
  await Promise.all(
    stories.map(async ({ id, image }) => {
      if (!image) return;
      const from = media.images[image.file]?.path;
      if (!from) throw new Error(`${image.file} hasn't been uploaded`);
      const picture = await send(zone, 'GET', from);
      await send(
        zone,
        'PUT',
        storyPicturePath(id, image.file),
        await picture.arrayBuffer(),
      );
    }),
  );
}

/** One signed request to the zone. Its error names the path, never the signed link. */
async function send(
  zone: StorageZone,
  method: 'GET' | 'PUT',
  key: string,
  body?: ArrayBuffer,
): Promise<Response> {
  const headers = body && { 'content-type': 'image/webp' };
  const res = await timedFetch('bunny')(
    presignStorageUrl(zone, { method, key, expiresIn: LINK_SECONDS, headers }),
    {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!res.ok)
    throw new Error(
      `The images zone answered ${res.status} to ${method} ${key}`,
    );
  return res;
}
