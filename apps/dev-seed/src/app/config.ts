/**
 * The dev-seed Job's settings (OpenTofu sets them on the Cloud Run Job, modules/gcp/dev_seed.tf).
 * The password is never in the environment: SURREAL_PASSWORD_SECRET names its secret.
 */
export interface SeedConfig {
  url: string;
  namespace: string;
  database: string;
  /** The dev-only system user, `dev_seed`. */
  username: string;
  passwordSecret: string;
  /** Clerk's Backend API key, for the staff test accounts (staff.ts). */
  clerkKeySecret: string;
  project: string;
  source: DatasetSource;
}

/**
 * Which set of stories the reset loads: the one compiled in from this public repository, or the
 * private one, whose two files are in a bucket (dataset/source.ts).
 */
export type DatasetSource =
  { set: 'repo' } | { set: 'private'; bucket: string };

/** The only place this may run. The database checks its own environment too. */
export const DEV_PROJECT = 'heisreal-dev';

export class RefusedError extends Error {}

/** DEV_SEED_DATASET: `repo` (also when unset) or `private`, which needs DEV_SEED_PRIVATE_BUCKET. */
function datasetSource(env: NodeJS.ProcessEnv): DatasetSource {
  const set = env['DEV_SEED_DATASET'] ?? 'repo';
  if (set === 'repo') return { set };
  if (set !== 'private')
    throw new RefusedError(
      `DEV_SEED_DATASET is repo or private, not ${JSON.stringify(set)}`,
    );
  const bucket = env['DEV_SEED_PRIVATE_BUCKET']?.trim();
  if (!bucket)
    throw new RefusedError(
      'DEV_SEED_DATASET is private, but DEV_SEED_PRIVATE_BUCKET is not set',
    );
  return { set, bucket };
}

/** Reads and checks the settings; refuses unless they say dev. */
export function seedConfig(env: NodeJS.ProcessEnv = process.env): SeedConfig {
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value)
      throw new Error(`Missing required environment variable ${name}`);
    return value;
  };
  if (env['DEV_SEED_ENVIRONMENT'] !== 'dev') {
    throw new RefusedError(
      `dev-seed only runs in dev (DEV_SEED_ENVIRONMENT is ${JSON.stringify(env['DEV_SEED_ENVIRONMENT'] ?? null)})`,
    );
  }
  const project = need('GCP_PROJECT');
  if (project !== DEV_PROJECT) {
    throw new RefusedError(
      `dev-seed only runs in ${DEV_PROJECT}, not ${project}`,
    );
  }
  return {
    url: need('SURREAL_URL'),
    namespace: need('SURREAL_NAMESPACE'),
    database: need('SURREAL_DATABASE'),
    username: need('SURREAL_USER'),
    passwordSecret: need('SURREAL_PASSWORD_SECRET'),
    clerkKeySecret: need('CLERK_SECRET_KEY_SECRET'),
    project,
    source: datasetSource(env),
  };
}
