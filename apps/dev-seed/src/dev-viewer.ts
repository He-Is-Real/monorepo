import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Surreal } from 'surrealdb';
import { DEV_PROJECT } from './app/config';
import { runCommand } from './media/run-command';

// A read-only look at dev's database for the developer tests and save-config, through the `backup` login: a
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

export function within<T>(promise: Promise<T>, what: string): Promise<T> {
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
 * A kubeconfig, readable only by you, that signs the dev context in with `token`: kubectl puts it
 * in front of your own, which still says where the cluster is. An argument (`--token`) would show
 * the token to every process on the computer.
 */
function signedIn(token: string): { kubeconfig: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'dev-viewer-'));
  const file = join(dir, 'config');
  const user = 'dev-viewer';
  writeFileSync(
    file,
    JSON.stringify({
      apiVersion: 'v1',
      kind: 'Config',
      contexts: [{ name: CONTEXT, context: { cluster: CONTEXT, user } }],
      users: [{ name: user, user: { token } }],
    }),
    { mode: 0o600 },
  );
  const own = process.env['KUBECONFIG'] || join(homedir(), '.kube', 'config');
  return {
    kubeconfig: [file, own].join(delimiter),
    remove: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        console.warn(`Couldn't delete ${dir}, which holds a token: delete it.`);
      }
    },
  };
}

/**
 * `kubectl port-forward` to dev's SurrealDB on a free local port, signed in with `token`; `port`
 * resolves with that port (the caller bounds the wait with `within`).
 */
function forward(token: string): { port: Promise<number>; stop: () => void } {
  const { kubeconfig, remove } = signedIn(token);
  const child = spawn(
    'kubectl',
    [
      '--context',
      CONTEXT,
      '-n',
      'database',
      'port-forward',
      'svc/surrealdb',
      ':8000',
    ],
    {
      env: { ...process.env, KUBECONFIG: kubeconfig },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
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
  // kubectl has read the file once it is forwarding, so a later Ctrl-C leaves nothing behind.
  port.then(remove, remove);
  return {
    port,
    stop: () => {
      child.kill('SIGKILL');
      remove();
    },
  };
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
      // Bounded: on a forward that stalled without dropping, `close` waits for ever.
      await within(db.close(), "leaving dev's SurrealDB").catch(
        () => undefined,
      );
      tunnel.stop();
    },
  };
}
