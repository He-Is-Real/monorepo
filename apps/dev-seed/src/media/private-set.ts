import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bucket } from '@google-cloud/storage';
import type { BunnyCaptions } from '@heisreal/story-cards/captions';
import { RefusedError } from '../app/config';
import { parseDataset, parseMedia } from '../app/dataset/shape';
import { PRIVATE_FILES } from '../app/dataset/source';
import type { Dataset } from '../app/dataset/types';
import type { BunnyMedia, ClipSpec } from '../app/media';
import { checkDataset } from '../app/plan';
import { type Bunny, encodedClip, recordImage, serialise } from './bunny';
import { putCaptions, putClip, putImage } from './put-media';

/**
 * Uploads the private set from a developer's folder: its media to dev's Bunny and its two JSON files
 * to the bucket the dev-seed Job reads. Prints ids, sizes, lengths and statuses, and its errors name
 * files and ids: never a key and never a story's words.
 */
export interface PrivateUpload {
  /** Holds dataset.json, `<clip>.mp4` or `<clip>.m4a` and `<image>.webp`. */
  dir: string;
  libraryId: string;
  bunny: Bunny;
  captionsApi: BunnyCaptions;
  bucket: Bucket;
  /** An image file's pixel size. */
  imageSize: (file: string) => { width?: number; height?: number };
  dryRun: boolean;
}

/** A clip's title at Bunny, found again by it. Housekeeping deletes only videos titled by a ULID. */
const clipTitle = (id: string) => `dev-seed-private/${id}`;
const imagePath = (id: string) => `dev-seed-private/${id}.webp`;

export async function uploadPrivateSet({
  dir,
  libraryId,
  bunny,
  captionsApi,
  bucket,
  imageSize,
  dryRun,
}: PrivateUpload): Promise<void> {
  const json = readFileSync(join(dir, PRIVATE_FILES.dataset), 'utf8');
  const dataset = parseDataset(json);
  const { clips, images } = filesUsed(dir, dataset, imageSize);
  // Every problem but Bunny's own, before anything goes up.
  checkDataset(dataset, standIns(clips, images));

  const media: BunnyMedia = { libraryId, clips: {}, images: {} };
  for (const { id, kind, file } of clips) {
    const title = clipTitle(id);
    const video = await putClip(bunny, { title, kind, file }, dryRun);
    if (!video) continue;
    media.clips[id] = encodedClip(kind, video);
    console.log(`${title}: ${JSON.stringify(media.clips[id])}`);
  }
  for (const { id, file, width, height } of images) {
    const path = imagePath(id);
    const stored = await putImage(bunny, { path, file }, dryRun);
    if (stored !== undefined && stored !== readFileSync(file).length)
      throw new Error(
        `${path} at Bunny is another picture than ${id}.webp; give a changed picture a new id`,
      );
    media.images[id] = recordImage(path, { width, height });
  }
  await putCaptions(captionsApi, dataset.stories, media, clipTitle, dryRun);

  if (dryRun) {
    console.log(
      'Dry run: nothing uploaded, and bunny-media.json and the bucket not changed.',
    );
    return;
  }
  const record = serialise(media);
  checkDataset(dataset, parseMedia(record)); // as the Job will
  writeFileSync(join(dir, PRIVATE_FILES.media), record);
  // The media record first, so a reset between the two never finds a story without its media.
  for (const [name, text] of [
    [PRIVATE_FILES.media, record],
    [PRIVATE_FILES.dataset, json],
  ]) {
    await bucket
      .file(name)
      .save(text, { contentType: 'application/json', resumable: false });
    console.log(`gs://${bucket.name}/${name}: written`);
  }
}

interface ClipFile {
  id: string;
  kind: ClipSpec['kind'];
  file: string;
}
interface ImageFile {
  id: string;
  file: string;
  width: number;
  height: number;
}

/** The file of each clip and image the stories use. Refuses, naming every one that is missing. */
function filesUsed(
  dir: string,
  { stories }: Dataset,
  imageSize: PrivateUpload['imageSize'],
): { clips: ClipFile[]; images: ImageFile[] } {
  const problems: string[] = [];
  const clips = unique(stories.map((s) => s.media?.clip)).flatMap((id) => {
    const found = (
      [
        { id, kind: 'video', file: join(dir, `${id}.mp4`) },
        { id, kind: 'audio', file: join(dir, `${id}.m4a`) },
      ] as const
    ).filter(({ file }) => existsSync(file));
    if (found.length !== 1)
      problems.push(
        `${id}: ${found.length === 0 ? 'no' : 'both an'} ${id}.mp4 (video) ${found.length === 0 ? 'or' : 'and'} ${id}.m4a (audio)`,
      );
    return found;
  });
  const images = unique(stories.map((s) => s.image?.file)).flatMap((id) => {
    const file = join(dir, `${id}.webp`);
    if (!existsSync(file)) {
      problems.push(`${id}: no ${id}.webp`);
      return [];
    }
    const { width, height } = imageSize(file);
    if (!width || !height) {
      problems.push(`${id}: ${id}.webp has no size, so it isn't a picture`);
      return [];
    }
    return [{ id, file, width, height }];
  });
  if (problems.length > 0)
    throw new RefusedError(
      `The folder has problems:\n  ${problems.join('\n  ')}`,
    );
  return { clips, images };
}

const unique = (ids: (string | undefined)[]) =>
  [...new Set(ids.filter((id) => id !== undefined))].sort();

/** The media record as it will be, before Bunny has said anything. */
const standIns = (clips: ClipFile[], images: ImageFile[]): BunnyMedia => ({
  clips: Object.fromEntries(
    clips.map(({ id, kind }) => [
      id,
      { kind, videoId: 'not-uploaded-yet', durationSeconds: 1 },
    ]),
  ),
  images: Object.fromEntries(
    images.map(({ id, width, height }) => [
      id,
      recordImage(imagePath(id), { width, height }),
    ]),
  ),
});
