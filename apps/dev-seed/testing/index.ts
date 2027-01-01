import { randomBytes } from 'node:crypto';
import { run, TestDatabase } from '@heisreal/database/integration-testing';
import type { StorageZone } from '@heisreal/story-cards/upload-signing';
import type { Surreal } from 'surrealdb';
import { DATASET } from '../src/app/dataset';
import { buildVars, fakeUploads } from '../src/app/plan';
import { resetEverything } from '../src/app/reset-dev';
import { reset } from '../src/app/seed';
import { nonsense } from './nonsense';

export { DATASET, PICTURE_STORY } from '../src/app/dataset';
export type { StoryFixture, ThemeFixture } from '../src/app/dataset';

/**
 * A SurrealDB (3.2.4, the real schema) set up the way dev is: its environment's name, version 0
 * of the legal texts (data/0002, in every environment) and the dev-only `dev_seed` login.
 * For integration tests: `@heisreal/dev-seed/testing`.
 */
export async function devDatabase(params: {
  environment: string | null;
}): Promise<{ t: TestDatabase; seeder: Surreal }> {
  const t = await TestDatabase.create({ migrate: false });
  await t.migrate(t.params({ environment: params.environment }));
  await t.createServices();
  const password = randomBytes(18).toString('hex');
  // What init.surql.tmpl's dev-seed line does in dev (modules/db-identity).
  await run(
    await t.root(),
    `USE NS ${t.namespace} DB ${t.database};
     DEFINE USER dev_seed ON DATABASE PASSWORD '${password}' ROLES EDITOR;`,
  ); // PASSWORD takes a literal only; the password is random hex
  return { t, seeder: await t.systemUser('dev_seed', password) };
}

/**
 * A dev database holding the whole dummy dataset (uploads are stand-ins with the media spec's
 * sizes and durations), loaded by the real reset. Other projects' integration tests read it
 * through their own service logins. `dataset`: the dummy dataset with a test's changes (two
 * stories given the same publishedDaysAgo are published at the same instant).
 */
export async function devDatabaseWithDataset(
  dataset = DATASET,
): Promise<TestDatabase> {
  const { t, seeder } = await devDatabase({ environment: 'dev' });
  await reset(seeder, buildVars(dataset, fakeUploads(), nonsense()));
  return t;
}

/** The whole reset, as the Job does it, with the pictures at Bunny (`zone`) and no staff accounts. */
export async function resetDev(
  seeder: Surreal,
  zone: StorageZone,
): Promise<void> {
  const uploads = fakeUploads();
  await resetEverything(
    seeder,
    zone,
    DATASET.stories,
    uploads,
    (staff) => buildVars(DATASET, uploads, nonsense(), { staff }),
    async () => [],
  );
}
