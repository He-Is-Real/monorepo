/**
 * Uploads the two private files (README.md, "The private files") from a folder outside this public
 * repository to the bucket the dev-seed Job reads. A developer runs it, signed in with gcloud ADC:
 *
 *   pnpm nx run dev-seed:upload-private --dir <folder>
 */
import { Storage } from '@google-cloud/storage';
import { DEV_PROJECT } from '../app/config';
import { privateFolder, runPrivateCommand } from './folder';
import { uploadPrivateFiles } from './upload';

/** modules/gcp/dev_seed.tf */
const BUCKET = `${DEV_PROJECT}-seed-private`;

runPrivateCommand('upload-private', () =>
  uploadPrivateFiles(
    privateFolder(),
    new Storage({ projectId: DEV_PROJECT }).bucket(BUCKET),
  ),
);
