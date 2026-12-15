import { connectDatabase } from '@heisreal/database';
import {
  type BunnyCaptions,
  BunnyCaptionsApi,
} from '@heisreal/story-cards/captions';
import type { SecretsService } from '@heisreal/secrets';
import { Surreal } from 'surrealdb';
import { RUNS } from './chores';
import { CLERK_SECRET_KEY, ClerkBackendUsers, type ClerkUsers } from './clerk';
import type { HousekeepingConfig } from './config';
import { BunnyImageZone, type ImageZone } from './images';
import {
  type MediaJobs,
  type MediaJobTopics,
  pubsubMediaJobs,
} from './media-jobs';
import { BunnyStreamLibrary, type StreamLibrary } from './stream';
import { type Log, runTasks, type Task } from './tasks';

/** What startHousekeeping uses from outside; tests replace Bunny, Clerk and the images zone. */
export interface Startup {
  config: HousekeepingConfig;
  secrets: SecretsService;
  log: Log;
  /** The chores to run; by default the run config.run names (chores.ts RUNS). */
  chores?: readonly Task[];
  stream?: (libraryId: string, key: string) => StreamLibrary;
  /** Bunny's caption calls, with the same library key (captions.ts). */
  captions?: (libraryId: string, key: string) => BunnyCaptions;
  clerk?: (key: string) => ClerkUsers;
  images?: (zone: {
    name: string;
    host: string;
    password: string;
  }) => ImageZone;
  mediaJobs?: (project: string, topics: MediaJobTopics) => MediaJobs;
}

/**
 * Reads the keys, connects as service:housekeeping and runs the chores. Answers the exit status
 * (main.ts). Bunny's key is only needed for video deletions, Clerk's for Clerk deletions and the
 * images zone's password for picture deletions, so a key that can't be used (no enabled version, no access, empty, not a Clerk key) is logged as an
 * error and that work waits; every other chore (erasure requests above all) still runs, and the
 * run answers 1 so it shows as failed.
 */
export async function startHousekeeping({
  config,
  secrets,
  log,
  chores = RUNS[config.run],
  stream = (libraryId, key) => new BunnyStreamLibrary(libraryId, key),
  captions: bunnyCaptions,
  clerk: clerkUsers = (key) => new ClerkBackendUsers(key),
  images: imageZone = (zone) => new BunnyImageZone(zone),
  mediaJobs: mediaJobTopics = pubsubMediaJobs,
}: Startup): Promise<number> {
  const { stream: streamKey, clerkKeySecret, images: imagesConfig } = config;
  const library = await openLibrary(
    streamKey,
    secrets,
    log,
    stream,
    bunnyCaptions,
  );
  const clerk = clerkKeySecret
    ? await openWithKey(
        async () => {
          const clerkKey = (await secrets.get(clerkKeySecret)).trim();
          if (!CLERK_SECRET_KEY.test(clerkKey)) {
            throw new Error(
              `Secret ${clerkKeySecret} isn't a Clerk secret key`,
            );
          }
          return clerkUsers(clerkKey);
        },
        log,
        "Clerk's key can't be used",
        (why) =>
          `Clerk's key (secret ${clerkKeySecret}) can't be used, so Clerk deletions wait: ${why}`,
      )
    : NOT_SET;
  const images = imagesConfig
    ? await openWithKey(
        async () => {
          const { zone, s3Host, passwordSecret } = imagesConfig;
          const password = (await secrets.get(passwordSecret)).trim();
          if (password === '') {
            throw new Error(`Secret ${passwordSecret} is empty`);
          }
          return imageZone({ name: zone, host: s3Host, password });
        },
        log,
        "The images zone's password can't be used",
        (why) =>
          `The images zone's password (secret ${imagesConfig.passwordSecret}) can't be used, so picture deletions wait: ${why}`,
      )
    : NOT_SET;
  const keyFailed = library.failed || clerk.failed || images.failed;
  // Pub/Sub needs no key: the Job's own identity may publish to media-jobs and transcribe-jobs
  // (housekeeping.tf).
  const mediaJobs = config.mediaJobTopics
    ? mediaJobTopics(config.project, config.mediaJobTopics)
    : null;
  const db = await connectDatabase(new Surreal(), config.database, secrets);
  try {
    log({
      message: 'housekeeping started',
      run: config.run,
      start: chores.map((c) => c.name),
      dryRun: config.dryRun,
      maxDeletions: config.maxDeletions,
      stream: library.stream !== null,
      clerk: clerk.client !== null,
      images: images.client !== null,
    });
    const code = await runTasks(
      chores,
      {
        db,
        stream: library.stream,
        captions: library.captions,
        clerk: clerk.client,
        images: images.client,
        mediaJobs,
        dryRun: config.dryRun,
        maxDeletions: config.maxDeletions,
        now: new Date(),
      },
      log,
    );
    return keyFailed ? 1 : code;
  } finally {
    await db.close().catch(() => undefined);
  }
}

/**
 * Bunny Stream's library and its caption calls, both with the library key; a key that can't be
 * used is logged as an error, and video deletions and caption repairs wait.
 */
async function openLibrary(
  streamKey: HousekeepingConfig['stream'],
  secrets: SecretsService,
  log: Log,
  stream: NonNullable<Startup['stream']>,
  bunnyCaptions: Startup['captions'] = (libraryId, key) =>
    new BunnyCaptionsApi(libraryId, async () => key),
): Promise<{
  stream: StreamLibrary | null;
  captions: BunnyCaptions | null;
  failed: boolean;
}> {
  const { client, failed } = await openWithKey(
    async () => {
      const key = (await secrets.get(streamKey.keySecret)).trim();
      if (key === '') throw new Error(`Secret ${streamKey.keySecret} is empty`);
      return {
        stream: stream(streamKey.libraryId, key),
        captions: bunnyCaptions(streamKey.libraryId, key),
      };
    },
    log,
    "Bunny Stream's key can't be used",
    (why) =>
      `Bunny Stream's key (secret ${streamKey.keySecret}) can't be used, so video deletions and caption repairs wait: ${why}`,
  );
  return {
    stream: client?.stream ?? null,
    captions: client?.captions ?? null,
    failed,
  };
}

/** A client a key opens, or null when its work waits (no key set, or it can't be used). */
interface Opened<T> {
  client: T | null;
  failed: boolean;
}

const NOT_SET: Opened<never> = { client: null, failed: false };

/**
 * Opens a client with its key; a key that can't be used is logged as an error, and that client's
 * work waits (`failed`, so the run answers 1).
 */
async function openWithKey<T>(
  open: () => Promise<T>,
  log: Log,
  message: string,
  error: (why: string) => string,
): Promise<Opened<T>> {
  try {
    return { client: await open(), failed: false };
  } catch (err) {
    // Cloud Logging reads `severity` from a JSON line: this one shows as an error.
    log({ severity: 'ERROR', message, error: error((err as Error).message) });
    return { client: null, failed: true };
  }
}
