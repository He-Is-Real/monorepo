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
    # An optional package made for one processor is installed only there.
    case "$*" in *"--cpu=$(from only)"*) echo native > node_modules/pkg/native.js ;; esac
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
  only: 'x64',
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
  // npx --yes pnpm@<the image's version> …
  writeFileSync(
    join(bin, 'npx'),
    '#!/usr/bin/env bash\n[ "$2" = pnpm@1.2.3 ] || exit 1\nshift 2\nexec pnpm "$@"\n',
  );
  for (const name of ['pnpm', 'npx']) chmodSync(join(bin, name), 0o755);
  git('init', '-q');
  commit({
    'pnpm-lock.yaml': lockfile(before),
    'pnpm-workspace.yaml': '',
    'apps/media-worker/image/Containerfile':
      'RUN corepack prepare pnpm@1.2.3 --activate\n',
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

for (const [javascript, expected] of [
  ['require("@heisreal/contracts")', ALL],
  ['load( "@heisreal/contracts")', ALL],
  ['$getTracer("@heisreal/contracts")', ALL],
  ["trace.getTracer('@heisreal/logging')", NOTHING],
])
  test(`a library's file, when the worker's JavaScript has ${javascript}`, () => {
    const before = { worker: javascript };
    const files = {
      'pnpm-lock.yaml': lockfile({ ...before, described: 'two' }),
    };
    assert.equal(decide(files, { before }), expected);
  });

test('a package that moves from one processor to the other counts', () => {
  assert.equal(decide({ 'pnpm-lock.yaml': lockfile({ only: 'arm64' }) }), ALL);
});

for (const [file, expected] of [
  ['apps/media-worker/image/Containerfile', ALL],
  ['.github/workflows/worker-os.yml', ALL],
  ['infra/worker-os/Containerfile', SYSTEM],
  ['apps/worker-agent/src/main.ts', SYSTEM],
  ['tools/scripts/worker-disk.sh', SYSTEM],
  ['infra/worker-os/rootfs/etc/café.conf', SYSTEM],
  ['.nvmrc', ALL],
  ['nx.json', NOTHING],
  ['tools/scripts/worker-os-changed.sh', NOTHING],
  // Watched by the workflow on main only (on.push.paths); a pull request starts it for anything.
  ['docs/runbooks/worker-os.md', NOTHING],
  ['libs/database/src/index.ts', NOTHING],
  ['apps/api-public-read/src/main.ts', NOTHING],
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

test('a change to no watched file builds nothing, without making anything to compare', () => {
  // A commit that does not build would build everything, had it made the files.
  const before = { broken: 'yes' };
  assert.equal(
    decide({ 'libs/database/src/index.ts': 'two' }, { before }),
    NOTHING,
  );
  assert.equal(decide({ 'libs/logging/src/index.ts': 'two' }, { before }), ALL);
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

// The jq of a step's `gh api` call, run on these runs (newest first) by a stub gh.
function ask(step, runs, number, attempt = 1) {
  const dir = tempFolder('worker-os-runs-');
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash\nwhile [ "$1" != --jq ]; do shift; done\njq -r "$2" <<<'${JSON.stringify({ workflow_runs: runs })}'\n`,
  );
  chmodSync(join(dir, 'gh'), 0o755);
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const { status } = spawnSync('bash', ['-e', '-c', step.run], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      EVENT: 'push',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_NUMBER: String(number),
      GITHUB_RUN_ATTEMPT: String(attempt),
      GITHUB_OUTPUT: output,
    },
  });
  return { status, output: readFileSync(output, 'utf8') };
}
const run = (run_number, conclusion) => ({
  run_number,
  conclusion,
  head_sha: `commit${run_number}`,
});

test('on main the base is the run before, and only if it succeeded', () => {
  const step = jobs.changes.steps.find((s) => s.id === 'base');
  const base = (runs) => ask(step, runs, 5).output;
  const ok = run(3, 'success');
  assert.equal(base([run(5, null), run(4, 'success'), ok]), 'sha=commit4\n');
  for (const conclusion of ['failure', 'cancelled'])
    assert.equal(base([run(5, null), run(4, conclusion), ok]), 'sha=\n');
  assert.equal(base([run(6, 'success'), run(5, null), ok]), 'sha=commit3\n');
  assert.equal(base([run(5, null)]), 'sha=\n');
});

test('an old run moves no dev tag past a newer one', () => {
  for (const [name, moves] of [
    ['worker-index', /manifest push/],
    ['release', /skopeo copy/],
  ]) {
    const { steps } = jobs[name];
    const guard = steps.findIndex((s) => /newer run/.test(s.name));
    assert.ok(guard >= 0 && guard < steps.findIndex((s) => moves.test(s.run)));
    // The stub gh ignores the address, so a filter there would go unseen.
    assert.doesNotMatch(steps[guard].run, /status=/);
    const stops = (newer, attempt) =>
      ask(steps[guard], [...newer, run(5, null), run(4, 'success')], 5, attempt)
        .status === 1;
    for (const attempt of [1, 2]) {
      assert.equal(stops([], attempt), false, `${name}: the newest run`);
      for (const conclusion of ['success', 'failure'])
        assert.equal(stops([run(6, conclusion)], attempt), true, name);
    }
    // A newer run still waiting, or replaced while it waited: normal on a first attempt.
    for (const conclusion of [null, 'cancelled']) {
      assert.equal(stops([run(6, conclusion)], 1), false, name);
      assert.equal(stops([run(6, conclusion)], 2), true, name);
    }
  }
});
