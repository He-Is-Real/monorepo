// The quick CRAP check before a push (../crap-check.mjs), its cached Nx targets
// (tools/nx/crap-coverage.mjs) and the pre-push hook (../install-hooks.sh).
//
//   node --test tools/scripts/tests/crap-check.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { coverageTarget } from '../../nx/crap-coverage.mjs';
import { overLimit, pushedBranch, stages } from '../crap-check.mjs';
import { mergeCoverage, score } from '../crap-report/coverage.mjs';
import {
  isScoredSource,
  isServiceConfig,
  portable,
} from '../crap-report/vitest-coverage.mjs';
import { tempFolder } from './temp-folder.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const FILE = 'apps/x/src/a.ts';
const loc = {
  start: { line: 1, column: 0 },
  end: { line: 9, column: 1 },
};
const fn = (name, complexity) => ({ file: FILE, name, complexity, loc });
const untested = (...fns) => score(fns, new Map());

test('with no test run, complexity 5 stays within the limit and 6 does not', () => {
  assert.deepEqual(overLimit(untested(fn("Function 'five'", 5)), []), []);
  const [six] = overLimit(untested(fn("Function 'six'", 6)), []);
  assert.equal(six.crap, 42);
  assert.equal(six.limit, 30);
});

test("a function's own ceiling is its limit", () => {
  const entry = (ceiling) => [
    { file: FILE, function: "Function 'six'", ceiling, reason: 'r', what: 'e' },
  ];
  const rows = untested(fn("Function 'six'", 6));
  assert.deepEqual(overLimit(rows, entry(42)), []);
  assert.equal(overLimit(rows, entry(41))[0].limit, 41);
});

test("unit tests run first, then the files' own integration tests, then the other projects'", () => {
  assert.deepEqual(
    stages(['libs/auth/src/a.ts'], ['auth', 'api-admin', 'api-user']),
    [
      { target: 'crap-coverage', projects: ['auth', 'api-admin', 'api-user'] },
      { target: 'crap-coverage-integration', projects: ['auth'] },
      {
        target: 'crap-coverage-integration',
        projects: ['api-admin', 'api-user'],
      },
    ],
  );
});

test('a push waits for unit tests only', () => {
  assert.deepEqual(stages(['libs/auth/src/a.ts'], ['auth', 'api-user'], true), [
    { target: 'crap-coverage', projects: ['auth', 'api-user'] },
  ]);
});

test('only a push of the checked-out commit to a branch counts', () => {
  const line = (sha, ref) => `refs/heads/l ${sha} ${ref} 000\n`;
  assert.equal(pushedBranch(line('abc', 'refs/heads/feat/x'), 'abc'), 'feat/x');
  assert.equal(pushedBranch(line('other', 'refs/heads/feat/x'), 'abc'), null);
  assert.equal(pushedBranch(line('abc', 'refs/tags/v1'), 'abc'), null);
  assert.equal(pushedBranch('', 'abc'), null);
});

test('cached coverage holds scored source by repository path, and merges with absolute paths', () => {
  const data = (n) => ({ statementMap: { 0: loc }, s: { 0: n }, fnMap: {} });
  const kept = portable({
    [join(repo, FILE)]: data(1),
    [join(repo, 'apps/x/src/a.spec.ts')]: data(1),
    [join(repo, 'apps/web/src/b.ts')]: data(1),
  });
  assert.deepEqual(Object.keys(kept), [FILE]);
  const merged = mergeCoverage([{ [join(repo, FILE)]: data(0) }, kept]);
  assert.deepEqual([...merged.keys()], [FILE]);
  assert.equal([...merged.get(FILE).values()][0].covered, true);
});

test('the check covers service source and its unit and integration configs only', () => {
  assert.ok(isScoredSource('libs/auth/src/a.ts'));
  for (const path of ['libs/web-ui/src/a.tsx', 'apps/x/integration/a.ts']) {
    assert.ok(!isScoredSource(path), path);
  }
  assert.ok(isServiceConfig('apps/x/vitest.integration.config.mts'));
  for (const path of [
    'apps/web/vitest.config.mts',
    'apps/x/vitest.scale.config.mts',
  ]) {
    assert.ok(!isServiceConfig(path), path);
  }
});

test("a cached target depends on everything the project's own test target reads", () => {
  const { name, target } = coverageTarget(
    repo,
    'apps/api-user/vitest.integration.config.mts',
  );
  assert.equal(name, 'crap-coverage-integration');
  assert.equal(target.cache, true);
  const declared = JSON.parse(
    readFileSync(join(repo, 'apps/api-user/package.json'), 'utf8'),
  ).nx.targets['test-integration'].inputs;
  for (const input of declared) {
    assert.ok(
      target.inputs.some((i) => JSON.stringify(i) === JSON.stringify(input)),
      JSON.stringify(input),
    );
  }
});

test('the pre-push hook runs the check without git variables and never blocks a push', () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
  );
  const root = tempFolder('crap-push-');
  const remote = tempFolder('crap-remote-');
  const run = (command, ...args) => {
    const r = spawnSync(command, args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  run('git', 'init', '-q', '--bare', remote);
  run('git', 'init', '-q', '-b', 'work');
  run('git', 'remote', 'add', 'origin', remote);
  mkdirSync(join(root, 'node_modules'));
  for (const path of ['install-hooks.sh', 'risk-hook.mjs', 'docs-check']) {
    cpSync(
      join(repo, 'tools/scripts', path),
      join(root, 'tools/scripts', path),
      { recursive: true },
    );
  }
  // A stand-in that says what it was given, then fails.
  writeFileSync(
    join(root, 'tools/scripts/crap-check.mjs'),
    `import { readFileSync } from 'node:fs';
console.log('check', process.argv[2], process.env.GIT_DIR, readFileSync(0, 'utf8').split(' ')[2]);
process.exit(1);
`,
  );
  run('bash', 'tools/scripts/install-hooks.sh');
  run(
    'git',
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '--no-verify',
    '--allow-empty',
    '-m',
    'x',
  );
  // As git sets it for a hook in a linked worktree.
  env.GIT_DIR = join(root, '.git');
  const pushed = run('git', 'push', 'origin', 'work');
  assert.match(pushed.stderr, /check --pre-push undefined refs\/heads\/work/);
});

test('the GitHub report skips drafts and runs when a pull request is marked ready', () => {
  const workflow = parse(
    readFileSync(join(repo, '.github/workflows/crap-report.yml'), 'utf8'),
  );
  assert.ok(workflow.on.pull_request.types.includes('ready_for_review'));
  assert.match(
    workflow.jobs['crap-report'].if,
    /!github\.event\.pull_request\.draft/,
  );
});
