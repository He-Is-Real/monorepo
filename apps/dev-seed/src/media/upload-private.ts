/**
 * Uploads the private set of stories (README.md, "The private dataset") from a folder outside this
 * public repository: what is missing of its media to the dev Bunny library and storage zone, then
 * dataset.json and the bunny-media.json it writes beside it to the bucket the dev-seed Job reads.
 * Running it again uploads no media.
 *
 *   pnpm nx run dev-seed:upload-private --dir <folder> [--library-id <id>] [--dry-run]
 *
 * A developer runs it, signed in with gcloud ADC: it reads the dev Bunny keys from Secret Manager and
 * writes the bucket. Needs ffprobe, which reads the pictures' sizes.
 */
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Storage } from '@google-cloud/storage';
import bunnyMedia from '../app/bunny-media.json';
import { DEV_PROJECT, RefusedError } from '../app/config';
import { probe } from './generate';
import { uploadPrivateSet } from './private-set';
import { devBunny } from './put-media';

const REPOSITORY = join(__dirname, '../../../..');
/** modules/gcp/dev_seed.tf */
const BUCKET = `${DEV_PROJECT}-seed-private`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      'library-id': { type: 'string', default: bunnyMedia.libraryId },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.dir) throw new RefusedError('--dir <folder> is required');
  const dir = resolve(values.dir);
  const fromHere = relative(REPOSITORY, dir);
  if (!fromHere.startsWith('..') && !isAbsolute(fromHere))
    throw new RefusedError(
      '--dir is inside this repository, which is public: keep the private set outside it',
    );
  const libraryId = values['library-id'];
  if (!/^\d+$/.test(libraryId))
    throw new RefusedError('--library-id is a number');
  await uploadPrivateSet({
    dir,
    libraryId,
    ...(await devBunny(libraryId)),
    bucket: new Storage({ projectId: DEV_PROJECT }).bucket(BUCKET),
    imageSize: probe,
    dryRun: values['dry-run'],
  });
}

main().catch((err) => {
  console.error(`upload-private failed: ${(err as Error).message}`);
  process.exit(err instanceof RefusedError ? 2 : 1);
});
