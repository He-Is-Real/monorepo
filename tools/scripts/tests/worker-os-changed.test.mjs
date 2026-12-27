// worker-os-changed.sh: which of the worker machines' images a change rebuilds. It runs in a
// throwaway repository with a stub pnpm that "builds" from the lockfile, so each case says what a
// lockfile change does to the files the images copy.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { tempFolder } from './temp-folder.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const script = join(repo, 'tools/scripts/worker-os-changed.sh');

// `install` in the repository does nothing; `nx` writes the build from the lockfile's lines;
// `install --prod` writes the installed packages and a note that differs every time, as pnpm does.
const PNPM = `#!/usr/bin/env bash
set -eu
from() { sed -n "s/^$1: //p" pnpm-lock.yaml; }
case "$*" in
  *--prod*)
    mkdir -p node_modules/pkg
    from installed > node_modules/pkg/index.js
    date +%N > node_modules/.modules.yaml ;;
  nx*)
    [ "$(from broken)" = "" ] || exit 1
    dist=apps/media-worker/dist
    mkdir -p $dist/workspace_modules/@heisreal/contracts infra/worker-os/agent
    from worker > $dist/main.js
    from agent > infra/worker-os/agent/agent.js
    from described > $dist/workspace_modules/@heisreal/contracts/api.yaml
    cp pnpm-lock.yaml pnpm-workspace.yaml $dist/
    echo '{}' > $dist/package.json ;;
esac
`;
const LOCK = {
  worker: 'one',
  installed: 'one',
  agent: 'one',
  described: 'one',
  website: 'one',
  broken: '',
};
const lockfile = (change = {}) =>
  Object.entries({ ...LOCK, ...change })
    .map(([k, v]) => `${k}: ${v}\n`)
    .join('');

/** A repository with one commit, then one that writes `files` → what the script printed for it. */
function decide(files, { base = 'HEAD^', before = {} } = {}) {
  const dir = tempFolder('worker-os-changed-');
  const bin = join(dir, 'bin');
  const work = join(dir, 'work');
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: work, stdio: 'pipe' },
    );
  const commit = (all) => {
    for (const [name, text] of Object.entries(all)) {
      mkdirSync(dirname(join(work, name)), { recursive: true });
      writeFileSync(join(work, name), text);
    }
    git('add', '-A');
    git('commit', '-qm', 'x');
  };
  mkdirSync(bin);
  mkdirSync(work);
  writeFileSync(join(bin, 'pnpm'), PNPM);
  chmodSync(join(bin, 'pnpm'), 0o755);
  git('init', '-q');
  commit({
    'pnpm-lock.yaml': lockfile(before),
    'pnpm-workspace.yaml': '',
    '.gitignore': 'dist\nagent\n',
  });
  commit(files);
  const { status, stdout, stderr } = spawnSync('bash', [script, base, 'HEAD'], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(git('worktree', 'list').toString(), /\n.+\n/);
  return stdout;
}
const NOTHING = 'worker=false\nbuild=false\n';
const SYSTEM = 'worker=false\nbuild=true\n';
const ALL = 'worker=true\nbuild=true\n';

for (const [what, files, expected] of [
  [
    'a package only the website uses',
    { 'pnpm-lock.yaml': lockfile({ website: 'two' }) },
    NOTHING,
  ],
  [
    "the worker's JavaScript",
    { 'pnpm-lock.yaml': lockfile({ worker: 'two' }) },
    ALL,
  ],
  [
    "the worker's installed packages",
    { 'pnpm-lock.yaml': lockfile({ installed: 'two' }) },
    ALL,
  ],
  [
    'the certificate agent',
    { 'pnpm-lock.yaml': lockfile({ agent: 'two' }) },
    SYSTEM,
  ],
  [
    "a library's file the worker never loads",
    { 'pnpm-lock.yaml': lockfile({ described: 'two' }) },
    NOTHING,
  ],
])
  test(`a lockfile change to ${what}`, () => {
    assert.equal(decide(files), expected);
  });

test("a library's file counts once the worker's JavaScript loads the library", () => {
  const loads = { worker: 'require("@heisreal/contracts")' };
  assert.equal(
    decide(
      { 'pnpm-lock.yaml': lockfile({ ...loads, described: 'two' }) },
      { before: loads },
    ),
    ALL,
  );
});

for (const [file, expected] of [
  ['apps/media-worker/image/Containerfile', ALL],
  ['.github/workflows/worker-os.yml', ALL],
  ['infra/worker-os/Containerfile', SYSTEM],
  ['apps/worker-agent/src/main.ts', SYSTEM],
  ['tools/scripts/worker-disk.sh', SYSTEM],
  ['tools/scripts/worker-os-changed.sh', NOTHING],
])
  test(`a change to ${file}`, () => {
    assert.equal(decide({ [file]: 'two' }), expected);
  });

test('an operating system change with an unrelated lockfile change still builds it', () => {
  const files = {
    'infra/worker-os/Containerfile': 'two',
    'pnpm-lock.yaml': lockfile({ website: 'two' }),
  };
  assert.equal(decide(files), SYSTEM);
});

test('everything is built when it cannot tell', () => {
  const website = { 'pnpm-lock.yaml': lockfile({ website: 'two' }) };
  assert.equal(decide(website, { base: '' }), ALL, 'no base');
  assert.equal(decide(website, { base: 'f'.repeat(40) }), ALL, 'unknown base');
  const broken = { 'pnpm-lock.yaml': lockfile({ broken: 'yes' }) };
  assert.equal(decide(broken), ALL, 'a commit that does not build');
});

// The workflow around it.
const { jobs } = parse(
  readFileSync(join(repo, '.github/workflows/worker-os.yml'), 'utf8'),
);
test('worker-os.yml builds only when the script says so', () => {
  for (const name of ['build', 'publish'])
    assert.match(jobs[name].if, /needs\.changes\.outputs\.build == 'true'/);
  assert.match(jobs.worker.if, /needs\.changes\.outputs\.worker == 'true'/);
});
test('worker-os.yml compares main with the last run that succeeded, so a cancelled run is not lost', () => {
  const step = jobs.changes.steps.find((s) => s.id === 'base');
  assert.match(
    step.run,
    /worker-os\.yml\/runs\?branch=main&event=push&status=success/,
  );
});
