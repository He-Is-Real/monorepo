// The throwaway worker machine's image (./worker-machine.Containerfile), built once for the CRAP
// report's media-worker-prepare check (../crap-report.mjs) and the worker scripts' tests
// (../tests/worker-machine.mjs). Its tag carries a hash of the Containerfile, so a changed
// Containerfile builds a new image and an unchanged one is never built again while Podman keeps
// it. Test files run in parallel processes: a lock (buildHoldingLock) lets one of them build while
// the others wait for the image.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const CONTAINERFILE = join(here, 'worker-machine.Containerfile');
const hash = createHash('sha256')
  .update(readFileSync(CONTAINERFILE))
  .digest('hex')
  .slice(0, 12);

/** The image's tag, for this Containerfile. */
export const IMAGE = `crap-report-worker-machine:${hash}`;

const LOCK = join(tmpdir(), `crap-report-worker-machine-${hash}.lock`);
const LIMIT_MS = 5 * 60 * 1000;
/** buildHoldingLock's answer when another process's build holds the lock. */
export const HELD = 'held';
const HELD_EXIT = 75; // flock -E: its exit code when the lock is held

const exists = () =>
  spawnSync('podman', ['image', 'exists', IMAGE], {
    timeout: 60_000,
    killSignal: 'SIGKILL',
  }).status === 0;

/**
 * Runs the build while holding the lock → a promise of '' when it built, HELD when another
 * process's build holds the lock (nothing was run), or the build's last error line.
 *
 * The lock is the kernel's (flock(1) on a file in the temporary directory), held by the build's
 * own processes: flock, then timeout and podman, which inherit its file. The kernel releases it
 * the moment the last of them ends, however it ends, so no lock is ever left behind and none is
 * ever taken over or removed. A build whose Node process was killed (SIGKILL) keeps the lock until
 * it ends, so the next run waits for it instead of starting a second build beside it; timeout
 * stops such a build at the limit (SIGTERM, then SIGKILL 5 s later). The build runs in its own
 * process group, which is killed at the limit and when this process exits. flock(1) and
 * timeout(1) come with util-linux and coreutils.
 *   lock, command, limitMs: the tests' own (default: the image's lock, podman build, 5 minutes)
 */
export function buildHoldingLock({
  lock = LOCK,
  command = ['podman', 'build', '-q', '-t', IMAGE, '-f', CONTAINERFILE, here],
  limitMs = LIMIT_MS,
} = {}) {
  return new Promise((done) => {
    const child = spawn(
      'flock',
      [
        '-n',
        '-E',
        String(HELD_EXIT),
        lock,
        'timeout',
        '-k',
        '5',
        String(limitMs / 1000),
        ...command,
      ],
      { detached: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const killGroup = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // the group has ended
      }
    };
    process.on('exit', killGroup);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off('exit', killGroup);
      done(result);
    };
    // At the limit the group is killed and this settles at once: a build that never closes its
    // output cannot hold the tests.
    const timer = setTimeout(() => {
      killGroup();
      finish(`no image after ${limitMs / 60000} minutes`);
    }, limitMs + 10_000);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      if (code === HELD_EXIT) return finish(HELD);
      if (code === 0) return finish('');
      if (code === 124)
        return finish(`no image after ${limitMs / 60000} minutes`);
      const lines = stderr.trim().split('\n');
      finish(lines[lines.length - 1] || `exit ${code}`);
    });
    child.on('error', (e) => finish(e.message));
  });
}

let ready;
/** Resolves once the image is here, building it when no process has; rejects with one line when it cannot be built. */
export function ensureImage() {
  ready ??= (async () => {
    const until = Date.now() + LIMIT_MS;
    while (!exists()) {
      if (Date.now() > until) break;
      const started = Date.now();
      const error = await buildHoldingLock();
      if (error === HELD) {
        await wait(500);
        continue;
      }
      process.stderr.write(
        `worker-machine: ${IMAGE} ${error ? 'build failed' : 'built'} in ${((Date.now() - started) / 1000).toFixed(1)} s\n`,
      );
      if (error)
        throw new Error(
          `the worker machine's image (${IMAGE}) could not be built: ${error}`,
        );
      return;
    }
    if (!exists())
      throw new Error(
        `the worker machine's image (${IMAGE}) was not built within ${LIMIT_MS / 60000} minutes`,
      );
  })();
  return ready;
}
