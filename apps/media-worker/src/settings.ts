import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isPicture } from './render';
import { StartError } from './stop-reason';

const LIBRARY = /^[0-9]{1,12}$/;
const NAME = /^[A-Za-z0-9_-]{1,255}$/;

/** The media worker's settings (image/start.sh or tools/scripts/media-worker.sh sets them), checked at start-up. */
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
  /**
   * With transcription on (TRANSCRIBE_ENABLED, TC9), the path of recognise.py (parakeet.ts); null
   * with it off. Dapr then also loads the transcribe-jobs component (dapr/transcribe/) and the
   * worker asks for that topic too.
   */
  recogniserScript: string | null;
}

/**
 * TRANSCRIBE_ENABLED (TC9): unset is off; anything but `true` or `false` stops the start-up, so a
 * typo never takes jobs. With it on, RECOGNISER_SCRIPT names recognise.py inside the worker image
 * (image/start.sh): a worker that can't recognise speech would take transcribe jobs off the queue
 * only to fail them.
 */
function recogniserScriptSetting(env: NodeJS.ProcessEnv): string | null {
  const value = env['TRANSCRIBE_ENABLED'];
  if (value === undefined || value === '' || value === 'false') return null;
  if (value !== 'true') {
    throw new StartError('TRANSCRIBE_ENABLED must be true or false');
  }
  const script = env['RECOGNISER_SCRIPT'];
  if (!script || !isAbsolute(script) || !existsSync(script)) {
    throw new StartError(
      'TRANSCRIBE_ENABLED is true, but RECOGNISER_SCRIPT (the speech recogniser) is not an existing absolute path',
    );
  }
  return script;
}

function setting(
  env: NodeJS.ProcessEnv,
  name: string,
  pattern?: RegExp,
): string {
  const value = env[name];
  if (!value || (pattern && !pattern.test(value))) {
    throw new StartError(`${name} is missing or malformed`);
  }
  return value;
}

/** Every setting, or the first one that is missing or wrong (the worker then doesn't start). */
export function workerSettings(
  env: NodeJS.ProcessEnv = process.env,
): WorkerSettings {
  const project = setting(env, 'GCP_PROJECT', NAME);
  const account = setting(env, 'MEDIA_WORKER_ACCOUNT');
  const writerUrl = URL.parse(setting(env, 'RESULT_WRITER_URL'));
  if (writerUrl?.protocol !== 'https:') {
    throw new StartError('RESULT_WRITER_URL must be an https address');
  }
  const library = setting(env, 'BUNNY_STREAM_LIBRARY_ID', LIBRARY);
  const keySecret = setting(env, 'BUNNY_STREAM_READONLY_KEY_SECRET', NAME);
  const workDir = setting(env, 'MEDIA_WORKER_WORK_DIR');
  const defaultPicture = setting(env, 'MEDIA_WORKER_DEFAULT_PICTURE');
  if (!isAbsolute(workDir) || !existsSync(workDir)) {
    throw new StartError(
      'MEDIA_WORKER_WORK_DIR must be an existing absolute path',
    );
  }
  if (
    !isAbsolute(defaultPicture) ||
    !existsSync(defaultPicture) ||
    !isPicture(readFileSync(defaultPicture).subarray(0, 12), 'jpeg')
  ) {
    throw new StartError(
      'MEDIA_WORKER_DEFAULT_PICTURE must be an existing absolute path to a JPEG',
    );
  }
  const port = Number(setting(env, 'APP_PORT', /^[0-9]{2,5}$/));
  // Dapr's sidecar sends it with every call; the server refuses anything without it.
  const appApiToken = setting(env, 'APP_API_TOKEN', /^[A-Za-z0-9_-]{32,}$/);
  const recogniserScript = recogniserScriptSetting(env);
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
    recogniserScript,
  };
}
