import { existsSync, readFileSync } from 'node:fs';
import type { Bucket } from '@google-cloud/storage';
import { RefusedError } from '../app/config';
import {
  parsePrivateFiles,
  PRIVATE_FILES,
  storageErrorCode,
} from '../app/private/files';
import { privateFile } from './folder';

/**
 * Puts both private files from `dir` in the bucket the dev-seed Job reads, once both pass the checks
 * the Job makes. Prints the names of the objects written, never what they hold.
 */
export async function uploadPrivateFiles(
  dir: string,
  bucket: Pick<Bucket, 'name' | 'file'>,
): Promise<void> {
  const read = (name: string) => {
    const file = privateFile(dir, name);
    if (!existsSync(file))
      throw new RefusedError(`there is no ${name} in --dir`);
    return readFileSync(file, 'utf8');
  };
  const text = {
    testStories: read(PRIVATE_FILES.testStories),
    aiConfig: read(PRIVATE_FILES.aiConfig),
  };
  parsePrivateFiles(text);
  for (const key of ['testStories', 'aiConfig'] as const) {
    const object = `gs://${bucket.name}/${PRIVATE_FILES[key]}`;
    try {
      await bucket
        .file(PRIVATE_FILES[key])
        .save(text[key], { contentType: 'application/json', resumable: false });
    } catch (err) {
      throw new Error(`couldn't write ${object} (${storageErrorCode(err)})`);
    }
    console.log(`${object}: written`);
  }
}
