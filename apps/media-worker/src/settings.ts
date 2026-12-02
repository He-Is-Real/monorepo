import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isPicture } from './render';

const LIBRARY = /^[0-9]{1,12}$/;
const NAME = /^[A-Za-z0-9_-]{1,255}$/;

/** The media worker's settings (tools/scripts/media-worker.sh sets them), checked at start-up. */
export interface WorkerSettings {
  project: string;
  account: string;
  /** The result writer: https only, its origin the audience of the worker's ID tokens. */
  writerUrl: URL;
  library: string;
  /** The Secret Manager name of the library's read-only key. */
  keySecret: string;
  workDir: string;
  defaultPicture: string;
  port: number;
  appApiToken: string;
}

function setting(
  env: NodeJS.ProcessEnv,
  name: string,
  pattern?: RegExp,
): string {
  const value = env[name];
  if (!value || (pattern && !pattern.test(value))) {
    throw new Error(`${name} is missing or malformed`);
  }
  return value;
}

/** Every setting, or the first one that is missing or wrong (the worker then doesn't start). */
export function workerSettings(
  env: NodeJS.ProcessEnv = process.env,
): WorkerSettings {
  const project = setting(env, 'GCP_PROJECT', NAME);
  const account = setting(env, 'MEDIA_WORKER_ACCOUNT');
  const writerUrl = new URL(setting(env, 'RESULT_WRITER_URL'));
  if (writerUrl.protocol !== 'https:') {
    throw new Error('RESULT_WRITER_URL must be https');
  }
  const library = setting(env, 'BUNNY_STREAM_LIBRARY_ID', LIBRARY);
  const keySecret = setting(env, 'BUNNY_STREAM_READONLY_KEY_SECRET', NAME);
  const workDir = setting(env, 'MEDIA_WORKER_WORK_DIR');
  const defaultPicture = setting(env, 'MEDIA_WORKER_DEFAULT_PICTURE');
  if (!isAbsolute(workDir) || !existsSync(workDir)) {
    throw new Error('MEDIA_WORKER_WORK_DIR must be an existing absolute path');
  }
  if (
    !isAbsolute(defaultPicture) ||
    !existsSync(defaultPicture) ||
    !isPicture(readFileSync(defaultPicture).subarray(0, 12), 'jpeg')
  ) {
    throw new Error(
      'MEDIA_WORKER_DEFAULT_PICTURE must be an existing absolute path to a JPEG',
    );
  }
  const port = Number(setting(env, 'APP_PORT', /^[0-9]{2,5}$/));
  // Dapr's sidecar sends it with every call; the server refuses anything without it.
  const appApiToken = setting(env, 'APP_API_TOKEN', /^[A-Za-z0-9_-]{32,}$/);
  return {
    project,
    account,
    writerUrl,
    library,
    keySecret,
    workDir,
    defaultPicture,
    port,
    appApiToken,
  };
}
