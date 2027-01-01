/**
 * dev-seed: resets the dev database to the dummy dataset and the AI check's private test stories and
 * configuration, read from a private bucket (app/private/files.ts). A Cloud Run Job, dev only
 * (modules/gcp/dev_seed.tf), started by the "Reset dev data" Action as ci-dev-seeder or by
 * a developer with `gcloud run jobs execute dev-seed --region europe-west2 --wait`.
 *
 * Exit status: 0 reset done; 1 failed (the log says which part: the database reset is one
 * transaction, but Clerk's test accounts and some pictures may already be done);
 * 2 refused, with nothing touched (not dev, or the dataset or a private file is missing or has a problem).
 * Prints counts, ids and reasons in the shared JSON log format (libs/logging): never a password, a
 * staff test account's address or anything a private file holds.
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
import { DATASET } from './app/dataset';
import type { BunnyMedia } from './app/media';
import { buildVars } from './app/plan';
import { loadPrivateFiles } from './app/private/files';
import { resetWithPictures } from './app/reset-dev';
import { ensureStaffAccounts, STAFF_EMAIL_SECRETS } from './app/staff';
import bunnyMedia from './app/bunny-media.json';

const CONNECT_TIMEOUT_MS = 15_000;

// libs/secrets' own Nest `Logger` lines in the same format.
Logger.overrideLogger(new JsonLogger());

async function main(): Promise<number> {
  let config, privateFiles;
  const media = bunnyMedia as BunnyMedia;
  try {
    config = seedConfig();
    // Every problem of the dataset and of the two private files, before anything is touched.
    privateFiles = await loadPrivateFiles(config.privateBucket, new Storage());
    buildVars(DATASET, media, privateFiles);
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
    const vars = buildVars(DATASET, media, privateFiles, { staff });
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
      `dev-seed: resetting ${config.namespace}/${config.database} as ${config.username} ` +
        `(${vars.stories.length} stories, ${vars.people.length + 1} people, ${vars.themes.length} themes)`,
    );
    const summary = await resetWithPictures(
      db,
      zone,
      DATASET.stories,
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
