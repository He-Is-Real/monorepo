import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { spawn } from 'node:child_process';
import { Surreal } from 'surrealdb';
import { DEV_PROJECT } from '../src/app/config';
import { runCommand } from './run-command';

// A read-only look at dev's database for the developer tests, through the `backup` login: a
// system VIEWER (infra/k8s/surrealdb/README.md) that changes nothing. It goes the way the media
// runbook's "Check for jobs with no copy left" does: a kubectl port-forward to the dev cluster's
// SurrealDB with your gcloud ADC (the cluster is private), signing in at database level. It needs
// the dev cluster's kubectl context, made once by `get-credentials` (infra/terraform/README.md,
// "Looking at the cluster").

const CONTEXT = 'gke_heisreal-dev_europe-west2_heisreal-dev';
const NAMESPACE = 'heisreal';
const DATABASE = 'main';
/** Each step here (the forward starting, signing in, one query) stops within a minute. */
const STEP_MS = 60_000;

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`${what}: no answer within ${STEP_MS / 1000} s`)),
        STEP_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * `kubectl port-forward` to dev's SurrealDB on a free local port, signed in with `token`; `port`
 * resolves with that port (the caller bounds the wait with `within`).
 */
function forward(token: string): { port: Promise<number>; stop: () => void } {
  const child = spawn(
    'kubectl',
    [
      '--context',
      CONTEXT,
      `--token=${token}`,
      '-n',
      'database',
      'port-forward',
      'svc/surrealdb',
      ':8000',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let errors = '';
  const port = new Promise<number>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      const found = /Forwarding from 127\.0\.0\.1:(\d+)/.exec(chunk.toString());
      if (found) resolve(Number(found[1]));
    });
    child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
    child.on('error', reject);
    child.on('exit', (code) =>
      reject(
        new Error(
          `kubectl port-forward to dev's SurrealDB ended (${code}): ${errors.trim()}`,
        ),
      ),
    );
  });
  return { port, stop: () => child.kill('SIGKILL') };
}

/** A read-only session on dev's database; `close` ends it and the port-forward. */
export async function devDatabaseViewer(): Promise<{
  db: Surreal;
  close: () => Promise<void>;
}> {
  const token = await runCommand(
    'gcloud',
    ['auth', 'application-default', 'print-access-token'],
    { what: 'your gcloud ADC access token', timeoutMs: STEP_MS },
  );
  const tunnel = forward(token);
  const db = new Surreal();
  try {
    const [port, [version]] = await Promise.all([
      within(tunnel.port, "kubectl port-forward to dev's SurrealDB"),
      new SecretManagerServiceClient().accessSecretVersion({
        name: `projects/${DEV_PROJECT}/secrets/surreal-backup-password/versions/latest`,
      }),
    ]);
    const password = version.payload?.data?.toString() ?? '';
    if (!password) throw new Error('surreal-backup-password is empty');
    await within(
      db.connect(`ws://127.0.0.1:${port}`, {
        namespace: NAMESPACE,
        database: DATABASE,
        authentication: {
          namespace: NAMESPACE,
          database: DATABASE,
          username: 'backup',
          password,
        },
        reconnect: false,
      }),
      "signing in to dev's SurrealDB as backup",
    );
  } catch (err) {
    await db.close().catch(() => undefined);
    tunnel.stop();
    throw err;
  }
  return {
    db,
    close: async () => {
      await db.close().catch(() => undefined);
      tunnel.stop();
    },
  };
}

/**
 * How many transcript paragraphs dev has stored on this video's file, or `null` while the story
 * has no file for the video.
 */
export async function storedParagraphs(
  db: Surreal,
  storyId: string,
  videoId: string,
): Promise<number | null> {
  const [rows] = await within(
    db.query<[{ paragraphs: number }[]]>(
      `SELECT array::len(transcript ?? []) AS paragraphs FROM type::record('storyFile', $video)
        WHERE story = type::record('story', $story);`,
      { video: videoId, story: storyId },
    ),
    "reading the story's file on dev",
  );
  return rows[0]?.paragraphs ?? null;
}

/**
 * The captions language dev has stored on this video's file (TC16: `storyFile.captions`), or
 * `null` while it has none.
 */
export async function storedCaptionsLanguage(
  db: Surreal,
  storyId: string,
  videoId: string,
): Promise<string | null> {
  const [rows] = await within(
    db.query<[{ language?: string }[]]>(
      `SELECT captions.language AS language FROM type::record('storyFile', $video)
        WHERE story = type::record('story', $story);`,
      { video: videoId, story: storyId },
    ),
    "reading the story's captions on dev",
  );
  return rows[0]?.language ?? null;
}

/** The story's state now and when its newest status entry was written (dev's clock). */
export async function storyState(
  db: Surreal,
  storyId: string,
): Promise<{ status: string; at: Date } | null> {
  const [rows] = await within(
    db.query<[{ status?: string; at?: string | Date }[]]>(
      `SELECT currentStatus.status AS status, currentStatus.at AS at
        FROM type::record('story', $story);`,
      { story: storyId },
    ),
    "reading the story's state on dev",
  );
  const row = rows[0];
  return row?.status && row.at
    ? { status: row.status, at: new Date(String(row.at)) }
    : null;
}
