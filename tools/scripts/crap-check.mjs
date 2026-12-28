#!/usr/bin/env node
// The CRAP report's warnings for this branch's own functions, before GitHub's report runs
// (crap-report.mjs has the score and the ceilings). It runs as few tests as it can:
//
// 1. No changed file the report scores: done.
// 2. Each function the branch adds or changes is scored as if no test ran it. One that stays within
//    its limit even so (complexity 5 or less: 5² + 5 = 30) can't be warned. None left: done. This says
//    nothing about whether it needs a test (AGENTS.md, "Tests"); an edit that adds complexity is
//    scored again.
// 3. For the rest, only the projects that depend on their files run, through cached Nx targets
//    (tools/nx/crap-coverage.mjs): unit tests, then the files' own projects' integration tests, then
//    the other projects'. It stops as soon as every function is within its limit. A bash function
//    needs the traced script tests instead.
//
//   pnpm crap [--base REF]       this branch's commits against REF (default origin/main)
//   crap-check.mjs --pre-push    the git pre-push hook (install-hooks.sh): as above against the pull
//                                request's base, only when the pushed branch has an open pull
//                                request that is not a draft. Unit tests only, so a push never waits
//                                minutes: a function they leave over its limit is named, for
//                                `pnpm crap` to score with the integration or traced bash tests
//
// It reads committed changes, so commit first. Warnings never fail it. It exits 1 when tests failed,
// and the hook ignores that too. GitHub's report stays the full one: it also sees a function left
// alone whose tests were removed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bash } from './crap-report.mjs';
import {
  BASH_SCOPE,
  bashBase,
  bashComplexities,
  bashFiles,
  hasShfmt,
} from './crap-report/bash-functions.mjs';
import { changedSinceBase, typescriptBase } from './crap-report/changes.mjs';
import { mergeCoverage, score } from './crap-report/coverage.mjs';
import {
  EXCEPTIONS,
  THRESHOLD,
  applyExceptions,
  readExceptions,
} from './crap-report/exceptions.mjs';
import { complexityLinter, functionsIn } from './crap-report/functions.mjs';
import {
  coverageFolder,
  isScoredSource,
} from './crap-report/vitest-coverage.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const SCOPE = ['apps', 'libs', ...BASH_SCOPE.map((s) => s.path)];
const UNIT = 'crap-coverage';
const INTEGRATION = 'crap-coverage-integration';

/** The rows over their limit (30, or their own ceiling), each with that limit. */
export function overLimit(rows, entries) {
  const { ceilings } = applyExceptions(rows, entries);
  return rows
    .map((r) => ({ ...r, limit: ceilings.get(r)?.ceiling ?? THRESHOLD }))
    .filter((r) => r.crap > r.limit);
}

/**
 * The test runs that can cover files, cheapest first, as [{ target, projects }]. dependents: the
 * projects that reach the files, the files' own included. unitOnly: the unit tests alone.
 */
export function stages(files, dependents, unitOnly = false) {
  const own = new Set(files.map((f) => f.split('/')[1]));
  return [
    { target: UNIT, projects: dependents },
    { target: INTEGRATION, projects: dependents.filter((p) => own.has(p)) },
    { target: INTEGRATION, projects: dependents.filter((p) => !own.has(p)) },
  ].filter((s) => s.projects.length > 0 && !(unitOnly && s.target !== UNIT));
}

/** The branch a push updates from the checked-out commit (git's pre-push lines), or null. */
export function pushedBranch(lines, head) {
  for (const line of lines.split('\n')) {
    const [, sha, remoteRef] = line.split(' ');
    if (sha === head && remoteRef?.startsWith('refs/heads/')) {
      return remoteRef.slice('refs/heads/'.length);
    }
  }
  return null;
}

const run = (command, args) =>
  spawnSync(command, args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
function must(command, ...args) {
  const r = run(command, args);
  if (r.status !== 0) {
    throw new Error(`${command} ${args.join(' ')}: ${r.stderr || r.error}`);
  }
  return r.stdout.trim();
}

/** The base of the branch's open, ready pull request, or null (none, a draft, or GitHub unreachable). */
function readyBase(branch) {
  const r = run('gh', [
    'pr',
    'view',
    branch,
    '--json',
    'state,isDraft,baseRefName',
  ]);
  if (r.status !== 0) return null;
  const pr = JSON.parse(r.stdout);
  return pr.state === 'OPEN' && !pr.isDraft ? `origin/${pr.baseRefName}` : null;
}

/** The files the branch changes that the report scores. */
function scoredFiles(base) {
  const changed = must(
    'git',
    '-c',
    'core.quotePath=false',
    'diff',
    '--name-only',
    '--diff-filter=d',
    `${base}...HEAD`,
    '--',
    ...SCOPE,
  ).split('\n');
  const scripts = new Set(bashFiles());
  return changed.filter(
    (f) => existsSync(join(repo, f)) && (isScoredSource(f) || scripts.has(f)),
  );
}

/** The functions the branch adds or changes in files. */
async function changedFunctions(files, base) {
  const eslint = await complexityLinter();
  const source = files.filter(isScoredSource);
  const scripts = files.filter((f) => !isScoredSource(f));
  const results = source.length > 0 ? await eslint.lintFiles(source) : [];
  const all = results.flatMap((r) =>
    functionsIn(r, r.filePath.slice(repo.length)),
  );
  if (scripts.length > 0 && hasShfmt()) {
    all.push(...bashComplexities(repo, scripts).functions);
  } else if (scripts.length > 0) {
    console.log(
      'CRAP: bash scripts left out, shfmt is missing (mise install).',
    );
  }
  const typescript = typescriptBase(eslint);
  const { functions } = await changedSinceBase(all, base, {
    paths: SCOPE,
    readBase: async (path, text) =>
      (await typescript(path, text)) ?? (await bashBase(path, text)),
  });
  const touched = new Set(functions.map(({ fn }) => fn));
  return { all, touched };
}

/** The Vitest config behind a project's target, or undefined when it has none. */
const configOf = (project, target) =>
  ['apps', 'libs']
    .map(
      (d) =>
        `${d}/${project}/vitest${target === UNIT ? '' : '.integration'}.config.mts`,
    )
    .find((config) => existsSync(join(repo, config)));

/** Runs one stage → { passed, coverage }, coverage from the projects whose tests passed. */
function runStage({ target, projects }) {
  const r = spawnSync(
    'pnpm',
    [
      'exec',
      'nx',
      'run-many',
      `--targets=${target}`,
      `--projects=${projects.join(',')}`,
      '--parallel=2',
      '--outputStyle=static',
    ],
    { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 },
  );
  if (r.status !== 0) console.log(r.stdout + r.stderr);
  const coverage = projects
    .map((p) => configOf(p, target))
    .map((config) => join(repo, coverageFolder(config), 'coverage-final.json'))
    .filter(existsSync)
    .map((f) => JSON.parse(readFileSync(f, 'utf8')));
  return { passed: r.status === 0, coverage };
}

/** The exceptions file's entries; its problems are the full report's to show. */
function ceilingEntries() {
  const path = join(repo, EXCEPTIONS);
  return existsSync(path)
    ? readExceptions(readFileSync(path, 'utf8')).entries
    : [];
}

/** Adds the traced bash tests' coverage; true when they passed. */
async function coverBash(coverage) {
  console.log('CRAP: running the traced bash tests...');
  const traced = await bash(join(repo, 'test-output/crap-check'), false);
  for (const [file, statements] of traced.coverage) {
    coverage.set(file, statements);
  }
  return traced.runs.every((r) => r.passed);
}

/**
 * Adds the coverage of the projects that reach source, stage by stage, until left() (the
 * TypeScript functions still over their limit) is empty; true when every test run passed.
 */
function coverSource(source, coverage, left, unitOnly) {
  const dependents = JSON.parse(
    must(
      'pnpm',
      '-s',
      'exec',
      'nx',
      'show',
      'projects',
      '--affected',
      `--files=${source.join(',')}`,
      '--json',
    ),
  );
  const runs = [];
  let passed = true;
  for (const { target, projects } of stages(source, dependents, unitOnly)) {
    const having = projects.filter((p) => configOf(p, target));
    const count = left().length;
    if (count === 0) break;
    if (having.length === 0) continue;
    console.log(
      `CRAP: checking ${count} complex function(s); ${target} of ${having.join(', ')}...`,
    );
    const result = runStage({ target, projects: having });
    passed &&= result.passed;
    runs.push(...result.coverage);
    for (const [file, statements] of mergeCoverage(runs)) {
      coverage.set(file, statements);
    }
  }
  return passed;
}

function printResult(left, count, passed) {
  for (const r of left) {
    console.log(
      `CRAP ${r.crap} (limit ${r.limit}): ${r.name}, complexity ${r.complexity}, coverage ${Math.round(r.coverage * 100)}%, ${r.file}:${r.line}`,
    );
  }
  console.log(
    left.length > 0
      ? `CRAP: ${left.length} over the limit. Split each, test it at the right level, or raise its ceiling with a reason in ${EXCEPTIONS}.`
      : `CRAP: ${count} changed function(s), all within the limit. Behaviour that matters still needs its test.`,
  );
  if (!passed) {
    console.log('CRAP: some tests failed, so their coverage is missing above.');
  }
}

/** The hook's result for functions the unit tests alone leave over their limit. */
function printUnscored(left) {
  for (const r of left) console.log(`CRAP: ${r.name}, ${r.file}:${r.line}`);
  console.log(
    `CRAP: unit tests alone leave the ${left.length} above over the limit. Run \`pnpm crap\` for the full score, unless you just did.`,
  );
}

async function check(base, unitOnly = false) {
  const files = scoredFiles(base);
  if (files.length === 0) return 0;
  if (run('git', ['diff', '--quiet', 'HEAD', '--', ...files]).status !== 0) {
    console.log(
      'CRAP: some of these files have uncommitted changes, so the result may be wrong.',
    );
  }
  const { all, touched } = await changedFunctions(files, base);
  const entries = ceilingEntries();
  const wanted = new Set(
    [...touched].map(
      (f) => `${f.file}:${f.loc.start.line}:${f.loc.start.column}`,
    ),
  );
  const coverage = new Map();
  const over = () =>
    overLimit(score(all, coverage), entries).filter((r) =>
      wanted.has(`${r.file}:${r.line}:${r.column}`),
    );
  const overInSource = () => over().filter((r) => isScoredSource(r.file));

  const untested = over();
  if (untested.length === 0) {
    console.log(
      `CRAP: ${touched.size} changed function(s), none can go over the CRAP limit, so no tests were run for scoring. Behaviour that matters still needs its test.`,
    );
    return 0;
  }
  let passed = true;
  if (!unitOnly && untested.some((r) => !isScoredSource(r.file))) {
    passed = await coverBash(coverage);
  }
  const source = [...new Set(overInSource().map((r) => r.file))];
  if (source.length > 0) {
    passed = coverSource(source, coverage, overInSource, unitOnly) && passed;
  }
  const left = over();
  if (unitOnly && left.length > 0) printUnscored(left);
  else printResult(left, touched.size, passed);
  return passed ? 0 : 1;
}

async function main(argv) {
  if (!argv.includes('--pre-push')) {
    const at = argv.indexOf('--base');
    return check(at === -1 ? 'origin/main' : argv[at + 1]);
  }
  const branch = pushedBranch(
    readFileSync(0, 'utf8'),
    must('git', 'rev-parse', 'HEAD'),
  );
  if (!branch || scoredFiles('origin/main').length === 0) return 0;
  const base = readyBase(branch);
  return base ? check(base, true) : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
