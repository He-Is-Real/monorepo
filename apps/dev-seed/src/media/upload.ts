/**
 * Uploads the dummy media to the DEV Bunny library and storage zone, once: each clip is
 * found again by its title (`dev-seed/<id>-<CLIPS_REVISION>`) and each image by its path (`dev-seed/<id>.webp`),
 * and only what's missing is uploaded, so running it again uploads nothing. It records Bunny's
 * video ids and encode results (size, duration) in src/app/bunny-media.json, which you commit;
 * the dev-seed Job reads that file, and copies the images to the stories' folders on each reset
 * (src/app/pictures.ts).
 *
 * A developer runs it (it needs the dev `bunny-stream-api-key` and `bunny-storage-password`
 * from Secret Manager, which only developers and tf-bunny can read):
 *
 *   pnpm nx run dev-seed:generate-media
 *   pnpm nx run dev-seed:transcribe-media
 *   pnpm nx run dev-seed:upload-media --args="--library-id <dev Stream library id> [--dry-run]"
 *
 * New files for the clips: change CLIPS_REVISION (src/app/media.ts), so they go up beside the old
 * ones. The deployed site plays the old videos until the new record is live; delete them then.
 *
 * The library id: `tools/scripts/tf.sh bunny output bunny` (stream_library_id). Prints ids,
 * sizes and statuses, never a key.
 *
 * Audio clips get the site's default thumbnail (media/default-audio-thumbnail.jpg) in place of
 * Bunny's speaker poster, once. Changing a clip's thumbnail counts as changed media for a story
 * that is already approved (only Bunny's generated frames don't), so after a run that
 * sets one, "Reset dev data" re-seeds the stories with the new `thumbnailPath`. In production
 * the processing workflow sets it before approval (docs/product/behaviour/sharing.md, REQ-SHR-105).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { SecretsService } from '@heisreal/secrets';
import { BunnyCaptionsApi, syncCaptions } from '@heisreal/story-cards/captions';
import { DEV_PROJECT } from '../app/config';
import { DATASET } from '../app/dataset';
import {
  type BunnyMedia,
  CLIPS,
  IMAGES,
  imagePath,
  type ClipId,
  type ImageId,
} from '../app/media';
import {
  Bunny,
  clipTitle,
  customThumbnail,
  recordClip,
  recordImage,
  serialise,
  VIDEO_STATUS,
} from './bunny';
import { clipFile, imageFile } from './ffmpeg';
import { MEDIA_DIR } from './generate';

const RECORD = join(__dirname, '../app/bunny-media.json');
const DEFAULT_AUDIO_THUMBNAIL = join(
  __dirname,
  '../../media/default-audio-thumbnail.jpg',
);
const STORAGE_ZONE = 'heisreal-dev-image-store';
const STORAGE_HOST = 'uk.storage.bunnycdn.com'; // the zone's region: London

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'library-id': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const libraryId = values['library-id'];
  if (!libraryId || !/^\d+$/.test(libraryId)) {
    throw new Error(
      '--library-id <the dev Stream library id> is required (tf.sh bunny output bunny)',
    );
  }
  const dryRun = values['dry-run'] ?? false;
  const secrets = new SecretsService(
    new SecretManagerServiceClient(),
    DEV_PROJECT,
  );
  const libraryKey = await secrets.get('bunny-stream-api-key');
  const bunny = new Bunny({
    libraryId,
    libraryKey,
    storageZone: STORAGE_ZONE,
    storagePassword: await secrets.get('bunny-storage-password'),
    storageHost: STORAGE_HOST,
  });

  const record = JSON.parse(readFileSync(RECORD, 'utf8')) as BunnyMedia;
  if (record.libraryId && record.libraryId !== libraryId) {
    throw new Error(
      `bunny-media.json is for library ${record.libraryId}, not ${libraryId}`,
    );
  }
  const media: BunnyMedia = {
    libraryId,
    clips: { ...record.clips },
    images: { ...record.images },
  };

  for (const [id, spec] of Object.entries(CLIPS) as [
    ClipId,
    (typeof CLIPS)[ClipId],
  ][]) {
    const clip = await uploadClip(bunny, id, spec, dryRun);
    if (clip) media.clips[id] = clip;
  }

  for (const [id, spec] of Object.entries(IMAGES) as [
    ImageId,
    (typeof IMAGES)[ImageId],
  ][]) {
    const image = await uploadImage(bunny, id, spec, dryRun);
    if (image) media.images[id] = image;
  }

  await putCaptions(
    new BunnyCaptionsApi(libraryId, async () => libraryKey),
    media,
    dryRun,
  );

  if (dryRun) {
    console.log('Dry run: bunny-media.json not changed.');
    return;
  }
  writeFileSync(RECORD, serialise(media));
  console.log(`Wrote ${RECORD}. Commit it; the dev-seed Job reads it.`);
}

/**
 * One clip: found by its title or uploaded, waited for until Bunny has encoded it, and given the
 * default thumbnail when it is audio. Returns what bunny-media.json records for it, or undefined
 * on a dry run that would have to upload or wait.
 */
async function uploadClip(
  bunny: Bunny,
  id: ClipId,
  spec: (typeof CLIPS)[ClipId],
  dryRun: boolean,
): Promise<BunnyMedia['clips'][ClipId] | undefined> {
  const title = clipTitle(id);
  const found = await bunny.findVideo(title);
  if (found.length > 1)
    throw new Error(
      `${title}: ${found.length} videos with this title; delete the extras`,
    );
  let guid = found[0]?.guid;
  if (!guid) {
    if (dryRun) {
      console.log(`${title}: missing, would upload ${clipFile(id, spec)}`);
      return undefined;
    }
    guid = await bunny.uploadVideo(
      title,
      readFileSync(join(MEDIA_DIR, clipFile(id, spec))),
    );
    console.log(
      `${title}: uploaded as ${guid}, waiting for Bunny to encode it`,
    );
  } else if (found[0].status !== VIDEO_STATUS.finished) {
    console.log(`${title}: found ${guid} (status ${found[0].status}), waiting`);
  }
  if (dryRun && found[0]?.status !== VIDEO_STATUS.finished) return undefined;
  let video = await bunny.waitForVideo(guid);
  if (spec.kind === 'audio' && !customThumbnail(video)) {
    if (dryRun) {
      console.log(`${title}: would set the default audio thumbnail`);
    } else {
      await bunny.setThumbnail(guid, readFileSync(DEFAULT_AUDIO_THUMBNAIL));
      video = await bunny.getVideo(guid);
      console.log(`${title}: default audio thumbnail set`);
    }
  }
  const clip = recordClip(id, spec, video);
  console.log(`${title}: ${JSON.stringify(clip)}`);
  return clip;
}

/**
 * The captions of the published stories' clips, where Bunny lacks them (REQ-TRN-022): the reset
 * doesn't send them, so without this the nightly run would put each right and log an error.
 */
async function putCaptions(
  captionsApi: BunnyCaptionsApi,
  { clips }: BunnyMedia,
  dryRun: boolean,
): Promise<void> {
  for (const { status, media } of DATASET.stories) {
    if (status !== 'approved' || !media?.captions) continue;
    const { clip, captions } = media;
    if (dryRun) {
      console.log(`${clipTitle(clip)}: would put its captions at Bunny`);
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
    console.log(`${clipTitle(clip)}: captions ${report.outcome}`);
  }
}

/** One image: uploaded unless already stored. Its record, or undefined on a dry run that would upload. */
async function uploadImage(
  bunny: Bunny,
  id: ImageId,
  spec: (typeof IMAGES)[ImageId],
  dryRun: boolean,
): Promise<BunnyMedia['images'][ImageId] | undefined> {
  const path = imagePath(id);
  const bytes = readFileSync(join(MEDIA_DIR, imageFile(id)));
  const size = await bunny.storedSize(path);
  if (size === null) {
    if (dryRun) {
      console.log(`${path}: missing, would upload ${bytes.length} bytes`);
      return undefined;
    }
    await bunny.putFile(path, bytes);
    console.log(`${path}: uploaded, ${bytes.length} bytes`);
  } else {
    console.log(`${path}: already there (${size} bytes)`);
  }
  return recordImage(path, spec);
}

main().catch((err) => {
  console.error(`upload-media failed: ${(err as Error).message}`);
  process.exit(1);
});
