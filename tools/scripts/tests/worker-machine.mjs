// A throwaway worker machine for the worker scripts' tests: a container of
// tools/scripts/crap-report/worker-machine.Containerfile (the CRAP report's media-worker-prepare
// check uses the same image, ../crap-report/worker-machine-image.mjs) with the script under test
// mounted read-only at the path it is installed at, so the script runs unchanged with its fixed
// paths (/var/lib/worker-identity, /run/worker-shell, /opt/media-worker …). The test mounts
// throwaway folders of its own at those paths and puts its stand-in programs first on PATH
// (/stubs). No network, and no systemd but in bootMachine's: nothing on this machine or the
// internet is touched.
//
// The script runs as `bash <script>` with BASH_ENV passed through (its folder mounted at the same
// path), so the CRAP report traces it (tools/scripts/crap-report.mjs, "Bash"). The stand-ins are
// /bin/sh scripts, which read no BASH_ENV, so they never show in a trace.
//
// Each container has a name this file keeps and a time limit; one that passes it is removed and
// its test fails naming the script. On SIGINT or SIGTERM the containers and work folders still
// here are removed before the process exits (./temp-folder.mjs); after the test file, whatever is
// left. Without
// Podman the tests skip; when the image cannot be built they fail saying so.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureImage, IMAGE } from '../crap-report/worker-machine-image.mjs';
import { onStop, tempFolder } from './temp-folder.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const LIMIT_MS = 30_000;

/** Where a path of the repository is on this machine. */
export const inRepo = (path) => join(repo, path);

/** The trace's folder on the machine when the CRAP report runs the tests (mounted at its own path), else undefined. */
export const traceFolder = process.env.BASH_ENV
  ? dirname(process.env.BASH_ENV)
  : undefined;

/** false, or why the tests skip here. */
export const skip =
  spawnSync('podman', ['--version'], { timeout: 20_000, killSignal: 'SIGKILL' })
    .status === 0
    ? false
    : 'Podman is not installed (the worker scripts run in a throwaway container)';

const containers = new Set();
const folders = new Set();

const removeContainer = (name) => {
  spawnSync('podman', ['rm', '-f', '-t', '0', name], {
    stdio: 'ignore',
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  containers.delete(name);
};
const removeFolder = (folder) => {
  if (!skip)
    spawnSync('podman', ['unshare', 'rm', '-rf', folder], {
      timeout: 20_000,
      killSignal: 'SIGKILL',
    });
  spawnSync('rm', ['-rf', folder]);
  folders.delete(folder);
};
function cleanUp() {
  for (const name of [...containers]) removeContainer(name);
  for (const folder of [...folders]) removeFolder(folder);
}
// On SIGINT or SIGTERM (and after the file) temp-folder.mjs runs this before it removes its
// folders, so Podman's files go through podman unshare first.
onStop(cleanUp);

/** A folder for one test file's machines, removed afterwards (Podman's own user owns some files). */
export function workFolder(name) {
  const work = tempFolder(`${name}-test-`);
  folders.add(work);
  return work;
}

/** Writes a file (and its folders); mode 0o755 for a stand-in program. */
export function put(path, content, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

/** podman run's -v and -e options for the script, mounts, stubs and env. */
function options({ script, installed, mounts, stubs, env }) {
  const volumes = [`${inRepo(script)}:${installed}:ro`];
  for (const [at, from] of Object.entries(mounts)) {
    volumes.push(
      from.endsWith(':ro') ? `${from.slice(0, -3)}:${at}:ro` : `${from}:${at}`,
    );
  }
  if (stubs) volumes.push(`${stubs}:/stubs:ro`);
  const settings = {
    PATH: '/stubs:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    ...env,
  };
  if (traceFolder) {
    volumes.push(`${traceFolder}:${traceFolder}`);
    settings.BASH_ENV = process.env.BASH_ENV;
  }
  return [
    ...volumes.flatMap((v) => ['-v', v]),
    ...Object.entries(settings).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
  ];
}

/** One line on stderr per container start and end, so a CI log shows which run hung (names and times only). */
const log = (script, name, what) =>
  process.stderr.write(`worker-machine: ${script} in ${name}: ${what}\n`);

// Set once a container passes the time limit: whatever made it hang would stop every later run
// in this file the same way, so they fail at once instead of each waiting out the limit.
let hung;

/** Runs podman with args and input → a promise of { stdout, stderr, status }; rejects past the limit. */
function podmanRun(name, args, input, script) {
  return new Promise((done, fail) => {
    const started = Date.now();
    const seconds = () => ((Date.now() - started) / 1000).toFixed(1);
    log(script, name, 'started');
    const child = spawn('podman', args, { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.stdin.end(input ?? '');
    const timer = setTimeout(() => {
      hung = script;
      log(script, name, `still running after ${seconds()} s; removed`);
      removeContainer(name);
      child.kill('SIGKILL');
      fail(
        new Error(
          `${script} did not end within ${LIMIT_MS / 1000} s on the worker machine (${name})`,
        ),
      );
    }, LIMIT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      removeContainer(name);
      log(script, name, `ended in ${seconds()} s, exit ${status}`);
      done({ stdout, stderr, status });
    });
  });
}

/**
 * Runs `bash <installed> ...args` on a new machine → a promise of { stdout, stderr, status }.
 *   script:  the script's repository path; installed: where the machine has it
 *   mounts:  { [path on the machine]: path here } (read-write; `:ro` at the end of the path here
 *            for read-only)
 *   stubs:   a folder here put first on PATH as /stubs
 *   env:     the script's environment, PATH aside
 *   after:   a shell command run on the machine after the script, its output in .after
 *   input:   the script's stdin
 *   podmanOptions: more options for `podman run`
 *   meanwhile: async (the container's name) => …, run while the script runs; the result waits
 *            for it
 */
export async function runOnMachine({
  script,
  installed,
  args = [],
  mounts = {},
  stubs,
  env = {},
  after: afterwards,
  input,
  podmanOptions = [],
  meanwhile,
}) {
  if (hung)
    throw new Error(
      `not started: an earlier run on the worker machine (${hung}) did not end`,
    );
  await ensureImage();
  const name = `worker-machine-${process.pid}-${randomBytes(4).toString('hex')}`;
  const command = afterwards
    ? [
        '/bin/sh',
        '-c',
        `bash "$0" "$@"; s=$?; (${afterwards}) >/tmp/after 2>&1; echo; echo "--after--"; cat /tmp/after; exit $s`,
        installed,
        ...args,
      ]
    : ['bash', installed, ...args];
  containers.add(name);
  const running = podmanRun(
    name,
    [
      'run',
      '--rm',
      '-i',
      '--name',
      name,
      '--network',
      'none',
      '--security-opt',
      'label=disable',
      ...podmanOptions,
      ...options({ script, installed, mounts, stubs, env }),
      IMAGE,
      ...command,
    ],
    input,
    script,
  );
  if (meanwhile) {
    try {
      await meanwhile(name);
    } catch (e) {
      removeContainer(name);
      await running.catch(() => undefined);
      throw e;
    }
  }
  const r = await running;
  if (afterwards) {
    const at = r.stdout.lastIndexOf('\n--after--\n');
    r.after = r.stdout.slice(at + 11);
    r.stdout = r.stdout.slice(0, at);
  }
  return r;
}

/**
 * Starts a machine with systemd as its first process, for units rather than one script → a promise
 * of { name, exec }; exec(...command) runs a command on it as root → { stdout, stderr, status }.
 * It is removed after the test file, or on a signal.
 *   mounts: { [path on the machine]: path in the repository }, all read-only
 */
export async function bootMachine({ mounts }) {
  await ensureImage();
  const name = `worker-machine-${process.pid}-${randomBytes(4).toString('hex')}`;
  containers.add(name);
  const podman = (...args) =>
    spawnSync('podman', args, {
      encoding: 'utf8',
      timeout: LIMIT_MS,
      killSignal: 'SIGKILL',
    });
  const started = podman(
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '--systemd=always',
    '--network',
    'none',
    '--security-opt',
    'label=disable',
    ...Object.entries(mounts).flatMap(([at, from]) => [
      '-v',
      `${inRepo(from)}:${at}:ro`,
    ]),
    IMAGE,
    '/usr/lib/systemd/systemd',
  );
  if (started.status !== 0)
    throw new Error(`the worker machine did not start: ${started.stderr}`);
  return { name, exec: (...command) => podman('exec', name, ...command) };
}

/** Resolves once ready() is true, checking every 100 ms; rejects after the time limit naming what. */
export async function until(ready, what) {
  const end = Date.now() + LIMIT_MS;
  while (!ready()) {
    if (Date.now() > end) throw new Error(`${what} did not happen`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
