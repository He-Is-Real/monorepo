/**
 * dev-seed: resets the dev database to one of two sets of stories: the dummy one compiled in from
 * this repository, or the private one in a bucket (DEV_SEED_DATASET). A Cloud Run Job, dev only
 * (modules/gcp/dev_seed.tf), started by the "Reset dev data" Action as ci-dev-seeder or by
 * a developer with `gcloud run jobs execute dev-seed --region europe-west2 --wait`.
 *
 * Exit status: 0 reset done; 1 failed (the log says which part: the database reset is one
 * transaction, but Clerk's test accounts and some pictures may already be done);
 * 2 refused, with nothing touched (not dev, or the dataset has a problem or couldn't be read).
 * Prints counts, ids and reasons in the shared JSON log format (libs/logging): never a password, a
 * staff test account's address or a story's words, since the private set must not reach a log.
 */
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { Storage } from '@google-cloud/storage';
import { writeLog } from '@heisreal/logging';
import { JsonLogger } from '@heisreal/logging/nest';
import { Logger } from '@nestjs/common';
import { SecretsService, withTimeout } from '@heisreal/secrets';
import { loadImagesZone } from '@heisreal/story-cards/images-zone';
import { Surreal } from 'surrealdb';
import { seedConfig } from './app/config';
import { loadSet } from './app/dataset/source';
import { buildVars } from './app/plan';
import { resetWithPictures } from './app/reset-dev';
import { ensureStaffAccounts, STAFF_EMAIL_SECRETS } from './app/staff';

const CONNECT_TIMEOUT_MS = 15_000;

// libs/secrets' own Nest `Logger` lines in the same format.
Logger.overrideLogger(new JsonLogger());

async function main(): Promise<number> {
  let config, dataset, media;
  try {
    config = seedConfig();
    // Checked here, before anything is touched.
    ({ dataset, media } = await loadSet(config.source, new Storage()));
  } catch (err) {
    writeLog('ERROR', `dev-seed refused: ${(err as Error).message}`);
    return 2;
  }

  const secrets = new SecretsService(
    new SecretManagerServiceClient(),
    config.project,
  );
  const [password, clerkKey, moderator, admin] = await Promise.all(
    [
      config.passwordSecret,
      config.clerkKeySecret,
      STAFF_EMAIL_SECRETS.Moderator,
      STAFF_EMAIL_SECRETS.Admin,
    ].map((name) => secrets.get(name)),
  );
  const db = new Surreal();
  try {
    // Clerk first: the reset records the accounts' Clerk ids.
    const staff = await ensureStaffAccounts(clerkKey.trim(), {
      Moderator: moderator,
      Admin: admin,
    });
    const vars = buildVars(dataset, media, { staff });
    const zone = await loadImagesZone(secrets);
    if (!zone) throw new Error('BUNNY_STORAGE_PASSWORD_SECRET is not set');
    await withTimeout(
      db.connect(config.url, {
        namespace: config.namespace,
        database: config.database,
        authentication: {
          namespace: config.namespace,
          database: config.database,
          username: config.username,
          password,
        },
        reconnect: false,
      }),
      CONNECT_TIMEOUT_MS,
      `Connecting to ${config.url}`,
    );
    writeLog(
      'INFO',
      `dev-seed: resetting ${config.namespace}/${config.database} as ${config.username} to the ${config.source.set} dataset ` +
        `(${vars.stories.length} stories, ${vars.people.length + 1} people, ${vars.themes.length} themes)`,
    );
    const summary = await resetWithPictures(
      db,
      zone,
      dataset.stories,
      media,
      vars,
    );
    writeLog('INFO', 'dev-seed: done', { summary });
    return 0;
  } catch (err) {
    writeLog('ERROR', `dev-seed failed: ${(err as Error).message}`);
    return 1;
  } finally {
    await db.close().catch(() => undefined);
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    writeLog('ERROR', `dev-seed failed: ${(err as Error).message}`);
    process.exit(1);
  },
);
