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
import { DATASET } from '../app/dataset';
import { type BunnyMedia, CLIPS, IMAGES, imagePath } from '../app/media';
import { clipTitle, recordClip, recordImage, serialise } from './bunny';
import { clipFile, imageFile } from './ffmpeg';
import { MEDIA_DIR } from './generate';
import { devBunny, putCaptions, putClip, putImage } from './put-media';

const RECORD = join(__dirname, '../app/bunny-media.json');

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
  const { bunny, captionsApi } = await devBunny(libraryId);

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

  for (const [id, spec] of Object.entries(CLIPS)) {
    const title = clipTitle(id);
    const file = join(MEDIA_DIR, clipFile(id, spec));
    const video = await putClip(
      bunny,
      { title, kind: spec.kind, file },
      dryRun,
    );
    if (!video) continue;
    media.clips[id] = recordClip(id, spec, video);
    console.log(`${title}: ${JSON.stringify(media.clips[id])}`);
  }

  for (const [id, spec] of Object.entries(IMAGES)) {
    const path = imagePath(id);
    const file = join(MEDIA_DIR, imageFile(id));
    const stored = await putImage(bunny, { path, file }, dryRun);
    if (stored !== undefined) media.images[id] = recordImage(path, spec);
  }

  await putCaptions(captionsApi, DATASET.stories, media, clipTitle, dryRun);

  if (dryRun) {
    console.log('Dry run: bunny-media.json not changed.');
    return;
  }
  writeFileSync(RECORD, serialise(media));
  console.log(`Wrote ${RECORD}. Commit it; the dev-seed Job reads it.`);
}

main().catch((err) => {
  console.error(`upload-media failed: ${(err as Error).message}`);
  process.exit(1);
});
