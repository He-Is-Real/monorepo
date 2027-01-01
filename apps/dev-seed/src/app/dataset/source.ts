import type { Storage } from '@google-cloud/storage';
import bunnyMedia from '../bunny-media.json';
import { type DatasetSource, RefusedError } from '../config';
import type { BunnyMedia } from '../media';
import { checkDataset } from '../plan';
import { DATASET } from './index';
import { parseDataset, parseMedia } from './shape';
import type { Dataset } from './types';

/** The private set's files, in its bucket and in the folder a developer uploads it from. */
export const PRIVATE_FILES = {
  dataset: 'dataset.json',
  media: 'bunny-media.json',
} as const;

/** The stories a reset loads, and what Bunny holds for them. */
export interface SeedSet {
  dataset: Dataset;
  media: BunnyMedia;
}

/**
 * The set the settings name, checked. Refuses one that can't be read or has a problem, without
 * quoting it: the private set's words never reach a log.
 */
export async function loadSet(
  source: DatasetSource,
  storage: Pick<Storage, 'bucket'>,
): Promise<SeedSet> {
  const set =
    source.set === 'repo'
      ? { dataset: DATASET, media: bunnyMedia as BunnyMedia }
      : await privateSet(source.bucket, storage);
  checkDataset(set.dataset, set.media);
  return set;
}

async function privateSet(
  bucket: string,
  storage: Pick<Storage, 'bucket'>,
): Promise<SeedSet> {
  const read = async (name: string) => {
    try {
      const [bytes] = await storage.bucket(bucket).file(name).download();
      return bytes.toString('utf8');
    } catch (err) {
      const { name: kind, code } = err as Error & { code?: unknown };
      throw new RefusedError(
        `couldn't read gs://${bucket}/${name} (${kind} ${code ?? 'without a code'})`,
      );
    }
  };
  const [dataset, media] = await Promise.all([
    read(PRIVATE_FILES.dataset),
    read(PRIVATE_FILES.media),
  ]);
  return { dataset: parseDataset(dataset), media: parseMedia(media) };
}
