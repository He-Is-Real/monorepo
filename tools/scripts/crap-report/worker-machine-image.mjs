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
const SUPERVISOR = join(here, 'build-supervisor.mjs');

const exists = () =>
  spawnSync('podman', ['image', 'exists', IMAGE], {
    timeout: 60_000,
    killSignal: 'SIGKILL',
  }).status === 0;

/**
 * The locked command: checks again that the image is missing (another run may have built it while
 * this one waited for the lock), then builds it. --isolation=chroot runs each RUN step as a
 * process of podman's own process group: with the default isolation a RUN step runs in its own
 * session and keeps running when podman is killed.
 */
export const BUILD_COMMAND = [
  'sh',
  '-c',
  'podman image exists "$1" || exec podman build --isolation=chroot -q -t "$1" -f "$2" "$3"',
  'sh',
  IMAGE,
  CONTAINERFILE,
  here,
];

/**
 * Runs the build while holding the lock → a promise of '' when it built (or the image was there
 * by then), HELD when another process's build holds the lock (nothing was run), or the build's
 * last error line.
 *
 * The lock is the kernel's (flock(1) on a file in the temporary directory), held by the build's
 * own processes: flock --no-fork becomes timeout, which runs ./build-supervisor.mjs, which runs
 * the command; each passes the lock file on. The kernel releases it when the last holder ends, so
 * no lock is ever left behind and none is ever taken over or removed. The spawned process
 * (timeout) leads the build's own process group, and the supervisor, which holds the lock, exits
 * only once every other member of that group has ended: a RUN step whose podman was killed is
 * stopped first, so the lock is never free while any part of the build still runs.
 *
 * A build whose Node process was killed (SIGKILL) keeps the lock until it ends, so the next run
 * waits for it instead of starting a second build beside it; timeout stops such a build at the
 * limit. At the limit, and when this process exits (also on Ctrl-C in the script tests, whose
 * temp-folder.mjs exits on SIGINT), timeout gets SIGTERM and passes it to the whole group; the
 * supervisor then stops what is left, and timeout sends SIGKILL to the group 5 s later if anything
 * still runs. If this process is still waiting 10 s after the limit, it kills the group itself.
 * flock(1) and timeout(1) come with util-linux and coreutils.
 *   lock, command, limitMs, env: the tests' own (default: the image's lock, BUILD_COMMAND,
 *   5 minutes, this environment)
 */
export function buildHoldingLock({
  lock = LOCK,
  command = BUILD_COMMAND,
  limitMs = LIMIT_MS,
  env = process.env,
} = {}) {
  return new Promise((done) => {
    const child = spawn(
      'flock',
      [
        '-n',
        '--no-fork',
        '-E',
        String(HELD_EXIT),
        lock,
        'timeout',
        '-k',
        '5',
        String(limitMs / 1000),
        process.execPath,
        SUPERVISOR,
        ...command,
      ],
      { detached: true, stdio: ['ignore', 'ignore', 'pipe'], env },
    );
    const signal = (target, name) => {
      try {
        process.kill(target, name);
      } catch {
        // it has ended
      }
    };
    // timeout passes SIGTERM to the whole group and the supervisor stops what is left.
    const stopBuild = () => signal(child.pid, 'SIGTERM');
    process.on('exit', stopBuild);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off('exit', stopBuild);
      done(result);
    };
    // timeout ends the build at the limit. If it hasn't 10 s later, the group is killed and this
    // settles at once: a build that never closes its output cannot hold the tests.
    const timer = setTimeout(() => {
      signal(-child.pid, 'SIGKILL');
      finish(`no image after ${limitMs / 60000} minutes`);
    }, limitMs + 10_000);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code, signal) => {
      // timeout dies by the signal that killed the build, so its status is that signal.
      if (signal) return finish(`the build was killed (${signal})`);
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
