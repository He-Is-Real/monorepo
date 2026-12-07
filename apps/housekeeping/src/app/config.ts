import type { DatabaseConfig } from '@heisreal/database';
import { RUNS, type RunName } from './chores';

/**
 * The housekeeping Job's settings (OpenTofu sets them on the Cloud Run Job,
 * modules/gcp/housekeeping.tf). Passwords and keys are never in the environment: the
 * `*_SECRET` variables name their Secret Manager secrets.
 */
export interface HousekeepingConfig {
  project: string;
  database: DatabaseConfig;
  stream: { libraryId: string; keySecret: string };
  /** Clerk's secret key's secret (CLERK_SECRET_KEY_SECRET), or null: Clerk deletions wait. */
  clerkKeySecret: string | null;
  /**
   * The images storage zone (BUNNY_STORAGE_ZONE, its S3 host BUNNY_STORAGE_S3_HOST, and its
   * password's secret BUNNY_STORAGE_PASSWORD_SECRET), or null: picture deletions wait.
   */
  images: { zone: string; s3Host: string; passwordSecret: string } | null;
  /** Only log what would be deleted. On unless HOUSEKEEPING_DRY_RUN is exactly `false`. */
  dryRun: boolean;
  /**
   * Each chore deletes (the media resend: sends) at most this many per run; the hand-run resend
   * reads this many open jobs at a time and sends them all.
   */
  maxDeletions: number;
  /** Which chores this run does (HOUSEKEEPING_CHORES, chores.ts RUNS): `nightly` unless set. */
  run: RunName;
  /** The media-jobs topic (MEDIA_JOBS_TOPIC), or null: the media resends refuse to start. */
  mediaJobsTopic: string | null;
}

export class RefusedError extends Error {}

const LIBRARY = /^[0-9]{1,12}$/;
const SECRET = /^[A-Za-z0-9_-]{1,255}$/;
const ZONE = /^[a-z0-9-]{1,64}$/;
const S3_HOST = /^[a-z0-9]+-s3\.storage\.bunnycdn\.com$/;
const TOPIC = /^[A-Za-z0-9_-]{1,255}$/;

export function housekeepingConfig(
  env: NodeJS.ProcessEnv = process.env,
): HousekeepingConfig {
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new RefusedError(`Missing environment variable ${name}`);
    return value;
  };
  // Read in this order, so a run with several bad settings is refused for the same one each time.
  const dryRun = readDryRun(env);
  const maxDeletions = readMaxDeletions(env);
  const stream = readStream(need);
  const clerkKeySecret = readClerkKeySecret(env);
  const images = readImages(env);
  const { run, mediaJobsTopic } = readRun(env);
  return {
    project: need('GCP_PROJECT'),
    database: {
      url: need('SURREAL_URL'),
      namespace: need('SURREAL_NAMESPACE'),
      database: need('SURREAL_DATABASE'),
      username: need('SURREAL_USER'),
      passwordSecret: need('SURREAL_PASSWORD_SECRET'),
    },
    stream,
    clerkKeySecret,
    images,
    dryRun,
    maxDeletions,
    run,
    mediaJobsTopic,
  };
}

/** The setting, trimmed, or null when unset or blank. */
const optional = (env: NodeJS.ProcessEnv, name: string): string | null =>
  env[name]?.trim() || null;

function readDryRun(env: NodeJS.ProcessEnv): boolean {
  const dryRun = env['HOUSEKEEPING_DRY_RUN']?.trim() ?? 'true';
  if (dryRun !== 'true' && dryRun !== 'false') {
    throw new RefusedError('HOUSEKEEPING_DRY_RUN must be true or false');
  }
  return dryRun === 'true';
}

function readMaxDeletions(env: NodeJS.ProcessEnv): number {
  const max = Number(env['HOUSEKEEPING_MAX_DELETIONS']?.trim() ?? '50');
  if (!Number.isInteger(max) || max < 1 || max > 500) {
    throw new RefusedError(
      'HOUSEKEEPING_MAX_DELETIONS must be a whole number from 1 to 500',
    );
  }
  return max;
}

function readStream(
  need: (name: string) => string,
): HousekeepingConfig['stream'] {
  const libraryId = need('BUNNY_STREAM_LIBRARY_ID');
  const keySecret = need('BUNNY_STREAM_API_KEY_SECRET');
  if (!LIBRARY.test(libraryId) || !SECRET.test(keySecret)) {
    throw new RefusedError(
      'BUNNY_STREAM_LIBRARY_ID must be numeric and BUNNY_STREAM_API_KEY_SECRET a secret name',
    );
  }
  return { libraryId, keySecret };
}

function readClerkKeySecret(env: NodeJS.ProcessEnv): string | null {
  const clerkKeySecret = optional(env, 'CLERK_SECRET_KEY_SECRET');
  if (clerkKeySecret !== null && !SECRET.test(clerkKeySecret)) {
    throw new RefusedError('CLERK_SECRET_KEY_SECRET must be a secret name');
  }
  return clerkKeySecret;
}

/** The images storage zone's three settings: all of them, or none. */
function readImages(env: NodeJS.ProcessEnv): HousekeepingConfig['images'] {
  const zone = optional(env, 'BUNNY_STORAGE_ZONE');
  const s3Host = optional(env, 'BUNNY_STORAGE_S3_HOST');
  const passwordSecret = optional(env, 'BUNNY_STORAGE_PASSWORD_SECRET');
  if (zone === null && s3Host === null && passwordSecret === null) return null;
  if (
    zone !== null &&
    ZONE.test(zone) &&
    s3Host !== null &&
    S3_HOST.test(s3Host) &&
    passwordSecret !== null &&
    SECRET.test(passwordSecret)
  ) {
    return { zone, s3Host, passwordSecret };
  }
  throw new RefusedError(
    'BUNNY_STORAGE_ZONE, BUNNY_STORAGE_S3_HOST (a Bunny S3 host) and BUNNY_STORAGE_PASSWORD_SECRET (a secret name) go together',
  );
}

/** The runs that send to the media-jobs topic, so need it. */
const SENDING_RUNS: readonly string[] = ['media-resend', 'media-resend-all'];

/** Which chores run, and the media-jobs topic the media resends need. */
function readRun(
  env: NodeJS.ProcessEnv,
): Pick<HousekeepingConfig, 'run' | 'mediaJobsTopic'> {
  const run = optional(env, 'HOUSEKEEPING_CHORES') ?? 'nightly';
  if (!Object.hasOwn(RUNS, run)) {
    throw new RefusedError(
      `HOUSEKEEPING_CHORES must be one of: ${Object.keys(RUNS).join(', ')}`,
    );
  }
  const mediaJobsTopic = optional(env, 'MEDIA_JOBS_TOPIC');
  if (mediaJobsTopic !== null && !TOPIC.test(mediaJobsTopic)) {
    throw new RefusedError('MEDIA_JOBS_TOPIC must be a topic name');
  }
  if (SENDING_RUNS.includes(run) && mediaJobsTopic === null) {
    throw new RefusedError(`The ${run} run needs MEDIA_JOBS_TOPIC`);
  }
  return { run: run as RunName, mediaJobsTopic };
}
