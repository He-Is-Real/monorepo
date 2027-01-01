import { RefusedError, seedConfig } from './config';

const DEV = {
  DEV_SEED_ENVIRONMENT: 'dev',
  GCP_PROJECT: 'heisreal-dev',
  SURREAL_URL: 'ws://surrealdb:8000',
  SURREAL_NAMESPACE: 'heisreal',
  SURREAL_DATABASE: 'main',
  SURREAL_USER: 'dev_seed',
  SURREAL_PASSWORD_SECRET: 'surreal-dev-seed-password',
  CLERK_SECRET_KEY_SECRET: 'clerk-secret-key',
};

describe('seedConfig', () => {
  it.each([
    ['another environment', { DEV_SEED_ENVIRONMENT: 'prod' }],
    ['no environment', { DEV_SEED_ENVIRONMENT: undefined }],
    ['another project', { GCP_PROJECT: 'heisreal-prod' }],
  ])('refuses %s', (_, change) => {
    expect(() => seedConfig({ ...DEV, ...change })).toThrow(RefusedError);
  });

  it('loads the repository’s stories unless told otherwise', () => {
    expect(seedConfig(DEV).source).toEqual({ set: 'repo' });
    expect(seedConfig({ ...DEV, DEV_SEED_DATASET: 'repo' }).source).toEqual({
      set: 'repo',
    });
  });

  it('loads the private stories from the bucket it is given', () => {
    expect(
      seedConfig({
        ...DEV,
        DEV_SEED_DATASET: 'private',
        DEV_SEED_PRIVATE_BUCKET: 'a-bucket',
      }).source,
    ).toEqual({ set: 'private', bucket: 'a-bucket' });
  });

  it.each([
    ['another dataset', { DEV_SEED_DATASET: 'public' }],
    ['an empty dataset', { DEV_SEED_DATASET: '' }],
    ['the private one without a bucket', { DEV_SEED_DATASET: 'private' }],
  ])('refuses to choose %s', (_, change) => {
    expect(() => seedConfig({ ...DEV, ...change })).toThrow(RefusedError);
  });
});
