#!/usr/bin/env node
// CRAP report for the services (every app but web, and every lib but web-ui) and the worker
// machines' bash scripts ("Bash" below). Runs each project's unit and integration Vitest config
// with V8 coverage, takes each function's complexity from ESLint's `complexity` rule, and scores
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
// Bash (SHS-1, Joel 2026-12-13): the scripts in BASH_SCOPE (crap-report/bash-functions.mjs: the
// worker machines' libexec, bin and profile.d scripts and the worker image's start.sh; another
// script joins by adding its path there) sit in the same lists, the same sums, the same line of 30
// and the same ceilings file. Their rows are "Bash function 'name'" (a function defined inside
// another is 'outer.inner') and "Bash script body", the commands outside every function.
// - Complexity, from shfmt's syntax tree (`shfmt --to-json`, pinned in mise.toml and the
//   workflows): branch points plus one, as ESLint counts TypeScript: each if and elif; each case
//   arm but a catch-all `*)` (an arm `a | b)` is one); each for, select, while and until; each &&
//   and || (between commands, in [[ ]] and in arithmetic); each ?: in arithmetic. A function's
//   count leaves out the functions defined inside it, and the script body leaves out every one.
// - Coverage: the share of a function's own commands that a test ran. The commands are the
//   tree's simple commands (an assignment-only one is named by its first variable), declarations
//   (local, export, readonly, declare), [[ ]], (( )) and let, including those inside $( ), <( )
//   and pipelines. Left out of both sums, since the trace never shows them as such: function
//   definitions, compound commands themselves (if, case, for, while, until, { }, ( ); their
//   commands count), and a redirection with no command. Commands in a string run later (a trap
//   handler, `bash -c "…"`) are not in the tree at all.
// - The trace: TRACED_TESTS below run with BASH_ENV naming a startup file (traceStartup) that
//   every non-interactive bash reads: it opens a file of its own under DIR/coverage/bash-trace
//   on BASH_XTRACEFD and sets -x, with PS4 giving the script (BASH_SOURCE), the line (LINENO) and
//   the function (FUNCNAME). A bash started as sh or in POSIX mode reads no BASH_ENV, so a test
//   runs a script as `bash script`. media-worker-prepare's check runs again in a throwaway
//   container (crap-report/prepare-check.Containerfile), where the scripts have their installed
//   paths. start.sh runs only in the worker image's tests: it has no trace.
// - Matching: a trace line shows a command of the tree when the script (by checkout path or
//   installed path) and the function are the same, the name is the same (any name when the
//   command's first word is not literal, as "$prepare"), and the line lies within the command's
//   lines, here-documents included (bash gives a command spanning lines its first line or its
//   last). Inside $( ) and <( ) bash's line numbers drift, so there the line is not compared.
// - A trace holds every value the scripts expand, secrets included (start.sh's API tokens):
//   nothing prints a trace line, and the report reads only those four fields, then deletes the
//   trace. DIR/coverage/bash-coverage.json keeps only which commands ran, for --skip-tests.
// Without shfmt the report has no bash rows and lists that as a failed run.
//
// The parts live in tools/scripts/crap-report/: coverage.mjs (the sums), functions.mjs (complexity
// and names), bash-functions.mjs and bash-coverage.mjs (the same for bash), changes.mjs (the
// pull-request section's diff and base), exceptions.mjs (the ceilings) and report.mjs
// (annotations and markdown). This file runs the tests and joins them.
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
import {
  bashCoverage,
  takeTraces,
  traceStartup,
} from './crap-report/bash-coverage.mjs';
import {
  bashBase,
  bashComplexities,
  bashFiles,
  BASH_SCOPE,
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
import { complexities, complexityLinter } from './crap-report/functions.mjs';
import { logLines, markdown } from './crap-report/report.mjs';

export {
  bashCoverage,
  firstWord,
  shows,
  traceHits,
  tracedName,
  traceStartup,
} from './crap-report/bash-coverage.mjs';
export {
  bashFiles,
  bashFunctions,
  bashTree,
  hasShfmt,
  repoPath,
} from './crap-report/bash-functions.mjs';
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

// The tests that run the bash in scope, run again with bash's trace on. start.sh runs only in
// the worker image's tests, which need the image built: too slow here, so it has no trace.
const TRACED_TESTS = [
  'tools/scripts/tests/worker-os-image-cleanup.test.mjs',
  'tools/scripts/tests/worker-identity.test.mjs',
];
const PREPARE_CHECK = 'infra/worker-os/checks/media-worker-prepare.sh';
const CHECK_IMAGE = 'crap-report-prepare-check';

/** Runs the scripts' node tests with BASH_ENV naming the trace's startup file; true when they passed. */
function traceTests(dir) {
  const startup = join(dir, 'startup.sh');
  writeFileSync(startup, traceStartup(dir));
  const result = spawnSync(process.execPath, ['--test', ...TRACED_TESTS], {
    cwd: repo,
    stdio: 'inherit',
    env: { ...process.env, BASH_ENV: startup },
  });
  return result.status === 0;
}

/**
 * Runs media-worker-prepare's check, as the worker image's build runs it, in a throwaway root
 * container (crap-report/prepare-check.Containerfile) with the trace on; true when it passed.
 */
function tracePrepareCheck(dir) {
  writeFileSync(join(dir, 'container-startup.sh'), traceStartup('/trace'));
  const podman = (...args) =>
    spawnSync('podman', args, { cwd: repo, stdio: 'inherit' }).status === 0;
  const rootfs = join(repo, 'infra/worker-os/rootfs');
  const mount = (from, to) => ['-v', `${from}:${to}:ro`];
  return (
    podman(
      'build',
      '-q',
      '-t',
      CHECK_IMAGE,
      '-f',
      'tools/scripts/crap-report/prepare-check.Containerfile',
      'tools/scripts/crap-report',
    ) &&
    podman(
      'run',
      '--rm',
      '--security-opt',
      'label=disable',
      ...mount(
        join(rootfs, 'usr/libexec/worker-os/media-worker-prepare'),
        '/usr/libexec/worker-os/media-worker-prepare',
      ),
      ...mount(
        join(rootfs, 'usr/lib/worker-os/media-worker/dev.env'),
        '/usr/lib/worker-os/media-worker/dev.env',
      ),
      ...mount(join(repo, dirname(PREPARE_CHECK)), '/checks'),
      '-v',
      `${dir}:/trace`,
      '-e',
      'BASH_ENV=/trace/container-startup.sh',
      CHECK_IMAGE,
      `/checks/${basename(PREPARE_CHECK)}`,
    )
  );
}

/**
 * The bash in scope → { functions, coverage, runs }. Runs the traced tests (unless skipTests),
 * reads and deletes their traces, and keeps only which commands they showed, in
 * dir/bash-coverage.json, which --skip-tests reuses. Without shfmt there are no bash rows, and a
 * failed run says so.
 */
function bash(coverageDir, skipTests) {
  if (!hasShfmt()) {
    return {
      functions: [],
      coverage: new Map(),
      runs: [
        { config: 'shfmt (not installed: no bash functions)', passed: false },
      ],
    };
  }
  const files = bashFiles();
  const { functions, commands } = bashComplexities(repo, files);
  const saved = join(coverageDir, 'bash-coverage.json');
  const runs = [
    { config: `bash trace: node --test ${TRACED_TESTS.join(' ')}` },
    { config: `bash trace: ${PREPARE_CHECK} (container)` },
  ];
  let coverage;
  if (skipTests) {
    const shown = existsSync(saved)
      ? new Set(JSON.parse(readFileSync(saved, 'utf8')))
      : new Set();
    for (const run of runs) run.passed = existsSync(saved);
    coverage = bashCoverage(commands, new Map());
    for (const [file, statements] of coverage) {
      for (const [k, s] of statements) s.covered = shown.has(`${file}\0${k}`);
    }
  } else {
    const dir = join(coverageDir, 'bash-trace');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    console.log('\n=== bash scripts (with bash trace)');
    runs[0].passed = traceTests(dir);
    runs[1].passed = tracePrepareCheck(dir);
    coverage = bashCoverage(commands, takeTraces(dir, files));
    rmSync(dir, { recursive: true, force: true });
    const shown = [];
    for (const [file, statements] of coverage) {
      for (const [k, s] of statements)
        if (s.covered) shown.push(`${file}\0${k}`);
    }
    writeFileSync(saved, JSON.stringify(shown));
  }
  return { functions, coverage, runs };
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
  const scripts = bash(coverageDir, argv.includes('--skip-tests'));
  for (const [file, statements] of scripts.coverage) {
    coverage.set(file, statements);
  }
  const eslint = await complexityLinter();
  const functions = [...(await complexities(eslint)), ...scripts.functions];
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
  const summary = [...runs, ...scripts.runs].map(({ config, passed }) => ({
    config,
    passed,
  }));
  let changed;
  if (argv.includes('--base')) {
    const typescript = typescriptBase(eslint);
    const since = await changedSinceBase(
      functions,
      argv[argv.indexOf('--base') + 1],
      {
        paths: ['apps', 'libs', ...BASH_SCOPE.map((s) => s.path)],
        readBase: async (oldPath, text) =>
          (await typescript(oldPath, text)) ?? (await bashBase(oldPath, text)),
      },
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
