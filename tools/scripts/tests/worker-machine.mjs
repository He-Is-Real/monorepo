// A throwaway worker machine for the worker scripts' tests: a container of
// tools/scripts/crap-report/worker-machine.Containerfile (the CRAP report's media-worker-prepare
// check uses the same image) with the script under test mounted read-only at the path it is
// installed at, so the script runs unchanged with its fixed paths (/var/lib/worker-identity,
// /run/worker-shell, /opt/media-worker …). The test mounts throwaway folders of its own at those
// paths and puts its stand-in programs first on PATH (/stubs). No network, no systemd: nothing on
// this machine or the internet is touched.
//
// The script runs as `bash <script>` with BASH_ENV passed through (its folder mounted at the same
// path), so the CRAP report traces it (tools/scripts/crap-report.mjs, "Bash"). The stand-ins are
// /bin/sh scripts, which read no BASH_ENV, so they never show in a trace.
//
// The first run builds the image (cached by Podman afterwards). Without Podman the tests skip.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
export const IMAGE = 'crap-report-worker-machine';
const CONTAINERFILE = 'tools/scripts/crap-report/worker-machine.Containerfile';

/** Where a path of the repository is on this machine. */
export const inRepo = (path) => join(repo, path);

/** false, or why the tests skip here. */
export const skip =
  spawnSync('podman', ['--version']).status === 0
    ? false
    : 'Podman is not installed (the worker scripts run in a throwaway container)';

let built = false;
function build() {
  if (built) return;
  const r = spawnSync(
    'podman',
    ['build', '-q', '-t', IMAGE, '-f', CONTAINERFILE, dirname(CONTAINERFILE)],
    { cwd: repo, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`podman build: ${r.stderr}`);
  built = true;
}

/** A folder for one test file's machines, removed afterwards (Podman's own user owns some files). */
export function workFolder(name) {
  const work = mkdtempSync(join(tmpdir(), `${name}-test-`));
  after(() => {
    if (!skip) spawnSync('podman', ['unshare', 'rm', '-rf', work]);
    spawnSync('rm', ['-rf', work]);
  });
  return work;
}

/** Writes a file (and its folders); mode 0o755 for a stand-in program. */
export function put(path, content, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

/**
 * Runs `bash <installed> ...args` on a new machine → spawnSync's result (stdout, stderr, status).
 *   script:  the script's repository path; installed: where the machine has it
 *   mounts:  { [path on the machine]: path here } (read-write; `:ro` at the end of the path here
 *            for read-only)
 *   stubs:   a folder here put first on PATH as /stubs
 *   env:     the script's environment, PATH aside
 *   after:   a shell command run on the machine after the script, its output in .after
 *   input:   the script's stdin
 *   podmanOptions: more options for `podman run`
 */
export function runOnMachine({
  script,
  installed,
  args = [],
  mounts = {},
  stubs,
  env = {},
  after: afterwards,
  input,
  podmanOptions = [],
}) {
  build();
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
  if (process.env.BASH_ENV) {
    volumes.push(
      `${dirname(process.env.BASH_ENV)}:${dirname(process.env.BASH_ENV)}`,
    );
    settings.BASH_ENV = process.env.BASH_ENV;
  }
  const command = afterwards
    ? [
        '/bin/sh',
        '-c',
        `bash "$0" "$@"; s=$?; (${afterwards}) >/tmp/after 2>&1; echo; echo "--after--"; cat /tmp/after; exit $s`,
        installed,
        ...args,
      ]
    : ['bash', installed, ...args];
  const r = spawnSync(
    'podman',
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'none',
      '--security-opt',
      'label=disable',
      ...podmanOptions,
      ...volumes.flatMap((v) => ['-v', v]),
      ...Object.entries(settings).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      IMAGE,
      ...command,
    ],
    { encoding: 'utf8', input: input ?? '' },
  );
  if (r.error) throw r.error;
  if (afterwards) {
    const at = r.stdout.lastIndexOf('\n--after--\n');
    r.after = r.stdout.slice(at + 11);
    r.stdout = r.stdout.slice(0, at);
  }
  return r;
}
