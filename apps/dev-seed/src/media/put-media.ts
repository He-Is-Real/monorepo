import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { SecretsService } from '@heisreal/secrets';
import {
  type BunnyCaptions,
  BunnyCaptionsApi,
  syncCaptions,
} from '@heisreal/story-cards/captions';
import { DEV_PROJECT } from '../app/config';
import type { StoryFixture } from '../app/dataset/types';
import type { BunnyMedia, ClipSpec } from '../app/media';
import {
  Bunny,
  customThumbnail,
  type StreamVideo,
  VIDEO_STATUS,
} from './bunny';

/**
 * Putting a set's media at dev's Bunny, once: what upload.ts (the repository's set) and
 * upload-private.ts (the private one) share. Each file is found again by its title or path, so only
 * what is missing goes up. Prints ids, sizes and statuses, never a key or a story's words.
 */
const DEFAULT_AUDIO_THUMBNAIL = join(
  __dirname,
  '../../media/default-audio-thumbnail.jpg',
);
const STORAGE_ZONE = 'heisreal-dev-image-store';
const STORAGE_HOST = 'uk.storage.bunnycdn.com'; // the zone's region: London

/** Dev's library and storage zone, with the keys only developers and tf-bunny can read. */
export async function devBunny(
  libraryId: string,
): Promise<{ bunny: Bunny; captionsApi: BunnyCaptions }> {
  const secrets = new SecretsService(
    new SecretManagerServiceClient(),
    DEV_PROJECT,
  );
  const libraryKey = await secrets.get('bunny-stream-api-key');
  return {
    bunny: new Bunny({
      libraryId,
      libraryKey,
      storageZone: STORAGE_ZONE,
      storagePassword: await secrets.get('bunny-storage-password'),
      storageHost: STORAGE_HOST,
    }),
    captionsApi: new BunnyCaptionsApi(libraryId, async () => libraryKey),
  };
}

/**
 * One clip: found by its title or uploaded, waited for until Bunny has encoded it, and given the
 * default thumbnail when it is audio. Undefined on a dry run that would have to upload or wait.
 */
export async function putClip(
  bunny: Bunny,
  {
    title,
    kind,
    file,
  }: { title: string; kind: ClipSpec['kind']; file: string },
  dryRun: boolean,
): Promise<StreamVideo | undefined> {
  const found = await bunny.findVideo(title);
  if (found.length > 1)
    throw new Error(
      `${title}: ${found.length} videos with this title; delete the extras`,
    );
  let guid = found[0]?.guid;
  if (!guid) {
    if (dryRun) {
      console.log(`${title}: missing, would upload ${file}`);
      return undefined;
    }
    guid = await bunny.uploadVideo(title, readFileSync(file));
    console.log(
      `${title}: uploaded as ${guid}, waiting for Bunny to encode it`,
    );
  } else if (found[0].status !== VIDEO_STATUS.finished) {
    console.log(`${title}: found ${guid} (status ${found[0].status}), waiting`);
  }
  if (dryRun && found[0]?.status !== VIDEO_STATUS.finished) return undefined;
  const video = await bunny.waitForVideo(guid);
  if (kind !== 'audio' || customThumbnail(video)) return video;
  if (dryRun) {
    console.log(`${title}: would set the default audio thumbnail`);
    return video;
  }
  await bunny.setThumbnail(guid, readFileSync(DEFAULT_AUDIO_THUMBNAIL));
  console.log(`${title}: default audio thumbnail set`);
  return bunny.getVideo(guid);
}

/**
 * One image, uploaded unless already stored. Its size at Bunny in bytes, or undefined on a dry run
 * that would upload.
 */
export async function putImage(
  bunny: Bunny,
  { path, file }: { path: string; file: string },
  dryRun: boolean,
): Promise<number | undefined> {
  const bytes = readFileSync(file);
  const stored = await bunny.storedSize(path);
  if (stored !== null) {
    console.log(`${path}: already there (${stored} bytes)`);
    return stored;
  }
  if (dryRun) {
    console.log(`${path}: missing, would upload ${bytes.length} bytes`);
    return undefined;
  }
  await bunny.putFile(path, bytes);
  console.log(`${path}: uploaded, ${bytes.length} bytes`);
  return bytes.length;
}

/**
 * The captions of the published stories' clips, where Bunny lacks them (REQ-TRN-022): the reset
 * doesn't send them, so without this the nightly run would put each right and log an error.
 */
export async function putCaptions(
  captionsApi: BunnyCaptions,
  stories: readonly StoryFixture[],
  { clips }: BunnyMedia,
  titleOf: (clip: string) => string,
  dryRun: boolean,
): Promise<void> {
  for (const { status, media } of stories) {
    if (status !== 'approved' || !media?.captions) continue;
    const { clip, captions } = media;
    if (dryRun) {
      console.log(`${titleOf(clip)}: would put its captions at Bunny`);
      continue;
    }
    const videoId = clips[clip]?.videoId;
    if (!videoId) throw new Error(`${clip} has no video for its captions`);
    const report = await syncCaptions(
      captionsApi,
      { videoId, captions },
      { reason: 'transcript', upload: 'if_missing' },
    );
    if (report.outcome !== 'ok' && report.outcome !== 'unchanged')
      throw new Error(
        `${clip}: its captions aren't at Bunny (${report.failure_code ?? report.outcome})`,
      );
    console.log(`${titleOf(clip)}: captions ${report.outcome}`);
  }
}
