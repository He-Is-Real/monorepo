import type { Surreal } from 'surrealdb';
import { lastReset } from './dev-database';
import { runCommand } from '../src/media/run-command';

// "Reset dev data" deletes every story on dev, a running test's too, and it runs after every deploy.
// A long test then sees its story vanish (a 404, "Something went wrong"), which looks like a bug in
// the site. These keep a long developer test from starting into a reset, and make it say so when one
// comes anyway.

/** The workflows that end in a reset of dev, from the merge on. */
const RESETTING = [
  'images.yml',
  'tofu-apply.yml',
  'dev-behavioural-tests.yml',
  'reset-dev-data.yml',
];
const WATCH_MS = 15_000;

/** Fails when a deploy or a reset of dev is under way; says so and goes on if `gh` can't tell. */
export async function expectNoDeployUnderWay(): Promise<void> {
  let runs: string;
  try {
    runs = await runCommand(
      'gh',
      [
        'api',
        'repos/He-Is-Real/monorepo/actions/runs?branch=main&per_page=50',
        '--jq',
        '.workflow_runs[] | select(.status != "completed") | .path',
      ],
      { what: 'looking for a deploy under way', timeoutMs: 30_000 },
    );
  } catch (err) {
    console.log(
      `${(err as Error).message}: going on without knowing whether a deploy is under way`,
    );
    return;
  }
  const busy = RESETTING.filter((file) =>
    runs.split('\n').some((path) => path.endsWith(`/${file}`)),
  );
  if (busy.length > 0) {
    throw new Error(
      `A deploy or reset of dev is under way (${busy.join(', ')}), and it would delete this ` +
        'test’s story. Run the test again when it has finished.',
    );
  }
}

/**
 * Runs `body`, and fails as soon as a reset of dev has deleted its story, naming the reset as the
 * cause rather than whatever `body` ran into.
 */
export async function failingOnReset<T>(
  db: Surreal,
  body: () => Promise<T>,
): Promise<T> {
  const before = await lastReset(db);
  const wasReset = () =>
    lastReset(db).then(
      (at) => at !== before,
      () => false, // an unreadable database is for the test's own steps to report
    );
  const deleted = (cause?: unknown) =>
    new Error(
      'Dev was reset while this test was running, which deleted its story: not a bug in the ' +
        'site. Every deploy to dev ends with a reset. Run the test again when no deploy is under way.',
      { cause },
    );
  let timer: NodeJS.Timeout | undefined;
  const reset = new Promise<never>((_, reject) => {
    timer = setInterval(
      () =>
        void wasReset().then((yes) => {
          if (yes) reject(deleted());
        }),
      WATCH_MS,
    );
  });
  try {
    return await Promise.race([body(), reset]);
  } catch (err) {
    if (await wasReset()) throw deleted(err);
    throw err;
  } finally {
    clearInterval(timer);
  }
}
