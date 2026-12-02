#!/usr/bin/env node
// CRAP report for the services (every app but web, and every lib but web-ui). Runs each
// project's unit and integration Vitest config with V8 coverage, takes each function's complexity
// from ESLint's `complexity` rule, and scores
//   CRAP = complexity² × (1 − coverage)³ + complexity
// where coverage is the share of the function's own statements (not those of functions inside
// it) that any run executed. Writes crap-report.json and crap-report.md to the output folder and
// the markdown to $GITHUB_STEP_SUMMARY when set. Exits 1 only when a test run or the script
// itself failed (the report is still written); scores and the exceptions file never fail it.
//
//   node tools/scripts/crap-report.mjs [--out DIR] [--skip-tests] [--base REF]
//
// With --base (the pull-request workflow passes the target branch), the report starts with the
// functions the branch adds or changes: those holding a line that `git diff --unified=0
// <merge-base>...HEAD` adds or removes, each line counted for the innermost function on it (a
// removed line on the base, carried to the same-named function), with the function's complexity
// on the merge base (from the same ESLint rule) or "new".
//
// Warnings, not a gate (J-2026-12-02): a function scoring over 30 (crap4j's line), or over its
// own ceiling, is warned. On a pull request each such function the branch adds or changes gets a
// GitHub warning annotation and is marked in its section; every summary lists all such functions
// in the services.
//
// Names: each function is named by its kind and its qualified name, the functions, classes and
// named objects around it then its own name, joined by dots: "Async method 'Bunny.waitForVideo'".
// An unnamed function is "<anonymous n>" under the name around it, n counting from 1 in source
// order. The base matching and the exceptions file use these names, and only a name that is
// unique in its file matches. A name holding "<anonymous n>" moves when unnamed functions are
// reordered, so it never matches the base ("?") and never takes a ceiling.
//
// Ceilings: tools/crap-exceptions.json, a JSON array, one entry per function:
//   { "file": "apps/x/src/a.ts", "function": "Async method 'Store.load'", "ceiling": 72,
//     "reason": "why splitting or a test is not worth it here, in plain words",
//     "date": "YYYY-MM-DD" }
// An entry raises that one function's limit from 30 to its ceiling (a number above 30); it never
// lets the function score anything. A new ceiling is the function's score rounded up, never
// higher. Raise one only when splitting or a test at the right level (AGENTS.md "Tests") is not
// worth it, and say why. A ceiling above the score rounded up gets a warning annotation at the
// function and comes first in the summary ("lower the ceiling to n": a ceiling only goes down).
// The summary also warns about an entry with no reason or no valid ceiling (it raises nothing), a
// malformed date, one whose function no longer exists or now scores 30 or under ("remove this
// exception"), one whose name matches several functions or holds "<anonymous n>", and two entries
// for one function; those apply no ceiling. Nothing in the file can stop the report.
//
// The summary is not echoed to the job log: names and reasons there would be read as workflow
// commands. Only the escaped annotations are printed.
//
// Integration configs start SurrealDB in Docker (libs/database's global setup). --skip-tests
// reuses the coverage already in DIR/coverage.
//
// The parts live in tools/scripts/crap-report/: coverage.mjs (the sums), functions.mjs (complexity
// and names), changes.mjs (the pull-request section's diff and base), exceptions.mjs (the
// ceilings) and report.mjs (annotations and markdown). This file runs the tests and joins them.
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changedSinceBase } from './crap-report/changes.mjs';
import { mergeCoverage, score } from './crap-report/coverage.mjs';
import {
  EXCEPTIONS,
  THRESHOLD,
  applyExceptions,
  readExceptions,
} from './crap-report/exceptions.mjs';
import { complexities, complexityLinter } from './crap-report/functions.mjs';
import { logLines, markdown } from './crap-report/report.mjs';

export {
  baseComplexity,
  counterpart,
  gitPath,
  parseDiff,
  touchedFunctions,
} from './crap-report/changes.mjs';
export { crap, mergeCoverage, score } from './crap-report/coverage.mjs';
export {
  THRESHOLD,
  applyExceptions,
  readExceptions,
} from './crap-report/exceptions.mjs';
export {
  complexityLinter,
  functionsIn,
  positional,
} from './crap-report/functions.mjs';
export {
  annotations,
  logLines,
  lowerAnnotations,
  markdown,
} from './crap-report/report.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const NOT_SERVICES = ['apps/web/', 'libs/web-ui/'];
const isService = (path) => !NOT_SERVICES.some((p) => path.startsWith(p));

/** Runs one Vitest config with V8 coverage into dir; true when its tests passed. */
function runWithCoverage(config, dir) {
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'vitest',
      'run',
      '--config',
      basename(config),
      '--coverage.enabled',
      '--coverage.provider=v8',
      '--coverage.reporter=json',
      `--coverage.reportsDirectory=${dir}`,
      // Libraries sit outside the app's root; the report keeps only service source.
      '--coverage.allowExternal',
    ],
    { cwd: join(repo, dirname(config)), stdio: 'inherit' },
  );
  return result.status === 0;
}

async function main(argv) {
  const out = resolve(
    argv.includes('--out')
      ? argv[argv.indexOf('--out') + 1]
      : join(repo, 'test-output/crap-report'),
  );
  const coverageDir = join(out, 'coverage');
  const configs = globSync('{apps,libs}/*/vitest{,.integration}.config.mts', {
    cwd: repo,
  })
    .filter(isService)
    .sort();
  const runs = configs.map((config) => ({
    config,
    dir: join(coverageDir, config.replaceAll('/', '_')),
  }));
  if (argv.includes('--skip-tests')) {
    for (const run of runs) run.passed = existsSync(run.dir);
  } else {
    rmSync(coverageDir, { recursive: true, force: true });
    mkdirSync(coverageDir, { recursive: true });
    for (const run of runs) {
      console.log(`\n=== ${run.config} (with coverage)`);
      run.passed = runWithCoverage(run.config, run.dir);
    }
  }
  const coverage = mergeCoverage(
    runs
      .map((r) => join(r.dir, 'coverage-final.json'))
      .filter(existsSync)
      .map((f) => JSON.parse(readFileSync(f, 'utf8'))),
  );
  const eslint = await complexityLinter();
  const functions = await complexities(eslint);
  const rows = score(functions, coverage);
  // Nothing in the exceptions file may stop the report: any failure is a problem in the summary.
  let read = { entries: [], problems: [] };
  try {
    if (existsSync(join(repo, EXCEPTIONS))) {
      read = readExceptions(readFileSync(join(repo, EXCEPTIONS), 'utf8'));
    }
  } catch (error) {
    read.problems.push(`it could not be read (${String(error.message)})`);
  }
  const applied = applyExceptions(rows, read.entries);
  for (const [r, exception] of applied.ceilings) r.exception = exception;
  const { lower } = applied;
  const problems = [...read.problems, ...applied.problems];
  const summary = runs.map(({ config, passed }) => ({ config, passed }));
  let changed;
  if (argv.includes('--base')) {
    const since = await changedSinceBase(
      eslint,
      functions,
      argv[argv.indexOf('--base') + 1],
    );
    const at = (f) => `${f.file}:${f.line}:${f.column}`;
    const bases = new Map(
      since.functions.map(({ fn, base }) => [
        at({ file: fn.file, ...fn.loc.start }),
        base,
      ]),
    );
    changed = rows
      .filter((r) => bases.has(at(r)))
      .map((r) => ({ ...r, base: bases.get(at(r)) }));
    console.log(
      `Changed since ${since.mergeBase}: ${changed.length} functions`,
    );
  }
  for (const line of logLines({ changed, lower })) console.log(line);
  const md = markdown({ rows, runs: summary, changed, problems, lower });
  mkdirSync(out, { recursive: true });
  const report = {
    threshold: THRESHOLD,
    runs: summary,
    lower: lower.map(({ row: r, ceiling, to }) => ({
      file: r.file,
      name: r.name,
      crap: r.crap,
      ceiling,
      to,
    })),
    problems,
    changed,
    functions: rows,
  };
  writeFileSync(
    join(out, 'crap-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  writeFileSync(join(out, 'crap-report.md'), md);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
  // Not echoed to the log: its text (names, reasons) would be read as workflow commands there.
  console.log(`\nCRAP report: ${join(out, 'crap-report.md')}`);
  return summary.every((r) => r.passed) ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
