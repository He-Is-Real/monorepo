// The throwaway worker machine's image (./worker-machine.Containerfile), built once for the CRAP
// report's media-worker-prepare check (../crap-report.mjs) and the worker scripts' tests
// (../tests/worker-machine.mjs). Its tag carries a hash of the Containerfile, so a changed
// Containerfile builds a new image and an unchanged one is never built again while Podman keeps
// it. Test files run in parallel processes: a lock folder in the temporary directory lets one of
// them build while the others wait for the image. A lock whose owner process has ended (a build
// that was killed) is taken over at once, and one older than the time limit is taken over too.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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

const exists = () =>
  spawnSync('podman', ['image', 'exists', IMAGE], {
    timeout: 60_000,
    killSignal: 'SIGKILL',
  }).status === 0;

/** Whether the process that wrote the lock's owner file has ended (false while unknown). */
function ownerEnded(lock) {
  let pid;
  try {
    pid = Number(readFileSync(join(lock, 'owner'), 'utf8').trim());
  } catch {
    return false; // just made, its owner not written yet
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
}

/**
 * Takes the lock → true, or false while another process holds it. The lock folder names its owner
 * (process id); a lock whose owner has ended (a build killed with SIGKILL, which no exit handler
 * sees) is taken over at once, and any lock past the limit is taken over too.
 */
export function takeLock(lock = LOCK) {
  try {
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), `${process.pid}\n`);
    return true;
  } catch {
    let age = 0;
    try {
      age = Date.now() - statSync(lock).mtimeMs;
    } catch {
      return takeLock(lock);
    }
    if (age < LIMIT_MS && !ownerEnded(lock)) return false;
    rmSync(lock, { recursive: true, force: true });
    return takeLock(lock);
  }
}

/** Runs podman build → a promise of its last error line, or '' when it built. */
function build() {
  return new Promise((done) => {
    const child = spawn(
      'podman',
      ['build', '-q', '-t', IMAGE, '-f', CONTAINERFILE, here],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const release = () => {
      child.kill('SIGKILL');
      rmSync(LOCK, { recursive: true, force: true });
    };
    process.on('exit', release);
    const finish = (error) => {
      clearTimeout(timer);
      process.off('exit', release);
      rmSync(LOCK, { recursive: true, force: true });
      done(error);
    };
    // At the limit the build is killed and this settles at once: a build that ignores the signal,
    // or never closes its output, cannot hold the tests.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(`no image after ${LIMIT_MS / 60000} minutes`);
    }, LIMIT_MS);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      const lines = stderr.trim().split('\n');
      finish(code === 0 ? '' : lines[lines.length - 1] || `exit ${code}`);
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
      if (!takeLock()) {
        await wait(500);
        continue;
      }
      const started = Date.now();
      process.stderr.write(`worker-machine: building ${IMAGE}\n`);
      const error = exists() ? '' : await build();
      process.stderr.write(
        `worker-machine: ${error ? 'build failed' : 'built'} in ${((Date.now() - started) / 1000).toFixed(1)} s\n`,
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
