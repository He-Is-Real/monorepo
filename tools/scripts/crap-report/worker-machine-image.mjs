// The throwaway worker machine's image (./worker-machine.Containerfile), built once for the CRAP
// report's media-worker-prepare check (../crap-report.mjs) and the worker scripts' tests
// (../tests/worker-machine.mjs). Its tag carries a hash of the Containerfile, so a changed
// Containerfile builds a new image and an unchanged one is never built again while Podman keeps
// it. Test files run in parallel processes: a lock (buildHoldingLock) lets one of them build while
// the others wait for the image.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const CONTAINERFILE = join(here, 'worker-machine.Containerfile');
const text = readFileSync(CONTAINERFILE, 'utf8');
const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
/** The Containerfile's one base image. */
const BASE = /^FROM (\S+)/m.exec(text)[1];

/** The image's tag, for this Containerfile. */
export const IMAGE = `crap-report-worker-machine:${hash}`;

// Each user has a Podman store, and so an image and a lock, of their own.
const LOCK = join(
  tmpdir(),
  `crap-report-worker-machine-${process.getuid()}-${hash}.lock`,
);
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
 *
 * Podman keeps a killed build's working container, with everything its RUN steps wrote, and names
 * it after the base image. So the build starts from a tag of the base image that only it uses
 * ($WORKER_IMAGE_BUILD, from buildHoldingLock), which gives the container a name that is only its
 * own, and ./build-supervisor.mjs removes both. --layers=false keeps it to that one container:
 * with layers, each RUN step gets another, named after an image made on the way.
 *   $1 the image, $2 its Containerfile, $3 the build's folder, $4 the base image
 */
export const BUILD_COMMAND = [
  'sh',
  '-c',
  `podman image exists "$1" && exit
base="localhost/$WORKER_IMAGE_BUILD:base"
podman image exists "$4" || podman pull -q "$4" || exit
podman tag "$4" "$base" || exit
exec podman build --isolation=chroot --layers=false -q --from "$base" -t "$1" -f "$2" "$3"`,
  'sh',
  IMAGE,
  CONTAINERFILE,
  here,
  BASE,
];

/**
 * Runs the build while holding the lock → a promise of '' when it built (or the image was there
 * by then), HELD when another process's build holds the lock (nothing was run), or the build's
 * last error line.
 *
 * The lock is the kernel's: flock(1) on a file in the temporary directory, which the kernel
 * releases when the last process holding it ends, so no lock is ever left behind and none is ever
 * taken over or removed. flock --no-fork becomes ./build-supervisor.mjs, which runs timeout and
 * the command in a process group of their own and passes the lock file on to them, so the lock is
 * held while the supervisor or any of them lives, and the supervisor exits only once that group
 * is empty (its header says how each kind of kill is handled). The lock is never free while any
 * part of the build still runs, except after two independent kills: the supervisor's and then
 * podman's, with a RUN step still running.
 *
 * A build whose Node process was killed (SIGKILL) keeps the lock until it ends, so the next run
 * waits for it instead of starting a second build beside it; timeout stops such a build at the
 * limit. When this process exits (also on Ctrl-C in the script tests, whose temp-folder.mjs exits
 * on SIGINT), the supervisor gets SIGTERM and stops the build. If this process is still waiting
 * 10 s after the limit, it kills the supervisor and settles; timeout still ends the build.
 * flock(1) and timeout(1) come with util-linux and coreutils.
 *
 * Each build has a name of its own, $WORKER_IMAGE_BUILD to the command. The supervisor removes
 * what a build of that name left in Podman's store before it frees the lock, and what an earlier
 * build left whose supervisor was killed before it could (the lock file lists those names).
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
        process.execPath,
        SUPERVISOR,
        lock,
        String(limitMs / 1000),
        ...command,
      ],
      {
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          ...env,
          WORKER_IMAGE_BUILD: `worker-image-build-${randomBytes(8).toString('hex')}`,
        },
      },
    );
    const signal = (target, name) => {
      try {
        process.kill(target, name);
      } catch {
        // it has ended
      }
    };
    // The supervisor passes SIGTERM on to the build's group and stops what is left.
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
    // timeout ends the build at the limit. If the supervisor hasn't ended 10 s later, it is killed
    // and this settles at once: a build that never closes its output cannot hold the tests.
    const timer = setTimeout(() => {
      signal(-child.pid, 'SIGKILL');
      finish(`no image after ${limitMs / 60000} minutes`);
    }, limitMs + 10_000);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    // The supervisor itself was killed: settle now. The build goes on under timeout, holding the
    // lock, and its share of stderr would hold 'close' until it ends.
    child.on('exit', (code, signal) => {
      if (signal) finish(`the build's supervisor was killed (${signal})`);
    });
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
