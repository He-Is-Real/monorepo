#!/usr/bin/env node
// CRAP report for the services (every app but web, and every lib but web-ui): a report, never a
// gate (Joel 2026-12-01). Runs each project's unit and integration Vitest config with V8
// coverage, takes each function's complexity from ESLint's `complexity` rule, and scores
//   CRAP = complexity² × (1 − coverage)³ + complexity
// where coverage is the share of the function's own statements (not those of functions inside
// it) that any run executed. Writes crap-report.json and crap-report.md to the output folder and
// the markdown to $GITHUB_STEP_SUMMARY when set. Exits 1 only when a test run or the script
// itself failed (the report is still written); the scores never fail it.
//
//   node tools/scripts/crap-report.mjs [--out DIR] [--skip-tests] [--base REF]
//
// With --base (the pull-request workflow passes the target branch), the report starts with the
// functions the branch adds or changes: those holding a line that `git diff --unified=0
// <merge-base>...HEAD` adds or removes, each line counted for the innermost function on it, with
// the function's complexity on the merge base (from the same ESLint rule) or "new".
//
// Integration configs start SurrealDB in Docker (libs/database's global setup). --skip-tests
// reuses the coverage already in DIR/coverage.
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
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const NOT_SERVICES = ['apps/web/', 'libs/web-ui/'];
const isService = (path) => !NOT_SERVICES.some((p) => path.startsWith(p));

export const crap = (complexity, coverage) =>
  complexity ** 2 * (1 - coverage) ** 3 + complexity;

const key = ({ start, end }) =>
  `${start.line}:${start.column}:${end.line}:${end.column}`;
const before = (a, b) =>
  a.line < b.line || (a.line === b.line && a.column <= b.column);
const within = (inner, outer) =>
  before(outer.start, inner.start) && before(inner.end, outer.end);

/** Istanbul coverage objects (one per run) → file → statement key → { loc, covered }. */
export function mergeCoverage(runs) {
  const files = new Map();
  for (const run of runs) {
    for (const [path, data] of Object.entries(run)) {
      const file = relative(repo, path);
      const statements = files.get(file) ?? new Map();
      files.set(file, statements);
      for (const [id, loc] of Object.entries(data.statementMap)) {
        const k = key(loc);
        const covered = data.s[id] > 0 || statements.get(k)?.covered === true;
        statements.set(k, { loc, covered });
      }
    }
  }
  return files;
}

/**
 * Functions ({ file, name, complexity, loc }) and merged coverage → scored rows, worst first.
 * Each statement counts for the innermost function around it. A file no run loaded is 0%
 * covered; so is a function with no statements of its own in a loaded file.
 */
export function score(functions, coverage) {
  const byFile = Map.groupBy(functions, (f) => f.file);
  const rows = [];
  for (const [file, fns] of byFile) {
    const own = new Map(fns.map((f) => [f, { total: 0, covered: 0 }]));
    for (const { loc, covered } of coverage.get(file)?.values() ?? []) {
      const around = fns.filter((f) => within(loc, f.loc));
      if (around.length === 0) continue;
      const inner = around.reduce((a, b) => (within(b.loc, a.loc) ? b : a));
      const count = own.get(inner);
      count.total += 1;
      if (covered) count.covered += 1;
    }
    for (const f of fns) {
      const { total, covered } = own.get(f);
      const cov = total === 0 ? 0 : covered / total;
      rows.push({
        crap: Math.round(crap(f.complexity, cov) * 10) / 10,
        complexity: f.complexity,
        coverage: Math.round(cov * 1000) / 1000,
        name: f.name,
        file,
        line: f.loc.start.line,
        column: f.loc.start.column,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      b.crap - a.crap || a.file.localeCompare(b.file) || a.line - b.line,
  );
}

/** ESLint set up to report every function's complexity with its whole range. */
async function complexityLinter() {
  const { ESLint } = await import('eslint');
  const { builtinRules } = await import('eslint/use-at-your-own-risk');
  const tseslint = (await import('typescript-eslint')).default;
  const core = builtinRules.get('complexity');
  // The core rule, reporting every function (max 0) with its whole range, not just its head.
  const all = {
    meta: core.meta,
    create: (context) =>
      core.create(
        Object.create(context, {
          options: { value: [0] },
          report: {
            value: ({ node, data }) =>
              context.report({
                loc: node.loc,
                message: JSON.stringify([
                  nameOf(node, data.name),
                  data.complexity,
                ]),
              }),
          },
        }),
      ),
  };
  return new ESLint({
    cwd: repo,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { crap: { rules: { complexity: all } } },
        rules: { 'crap/complexity': 'warn' },
      },
    ],
    ignorePatterns: [
      'apps/web/**',
      'libs/web-ui/**',
      '**/*.spec.ts',
      '**/*.test.ts',
      '**/*.d.ts',
    ],
  });
}

/** ESLint's name, plus the variable's for `const f = () => …`, which ESLint leaves unnamed. */
function nameOf(node, name) {
  const { parent } = node;
  return !node.id &&
    parent?.type === 'VariableDeclarator' &&
    parent.id.type === 'Identifier'
    ? `${name} '${parent.id.name}'`
    : name;
}

/** One ESLint result → functions ({ file, name, complexity, loc }). */
function functionsIn(result, file) {
  return result.messages.map((m) => {
    if (m.ruleId !== 'crap/complexity') {
      throw new Error(`${result.filePath}:${m.line}: ${m.message}`);
    }
    const [name, complexity] = JSON.parse(m.message);
    return {
      file,
      name,
      complexity,
      // ESLint columns are 1-based; Istanbul's are 0-based.
      loc: {
        start: { line: m.line, column: m.column - 1 },
        end: { line: m.endLine, column: m.endColumn - 1 },
      },
    };
  });
}

/** Every function in the service source with its complexity and full location. */
async function complexities(eslint) {
  const results = await eslint.lintFiles([
    'apps/*/src/**/*.{ts,tsx}',
    'libs/*/src/**/*.{ts,tsx}',
  ]);
  return results.flatMap((r) => functionsIn(r, relative(repo, r.filePath)));
}

/**
 * `git diff --unified=0` output → new path → { oldPath, added, removedAfter }: the new-side
 * lines added, and the new-side lines after which lines were removed (0 = before line 1).
 * A file the diff deletes is left out; a renamed file keeps its old path.
 */
export function parseDiff(text) {
  const files = new Map();
  let file = null;
  let oldPath = null;
  let inHunk = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null;
      oldPath = null;
      inHunk = false;
    } else if (!inHunk && line.startsWith('--- ')) {
      oldPath = line === '--- /dev/null' ? null : line.slice(6);
    } else if (!inHunk && line.startsWith('+++ ')) {
      if (line !== '+++ /dev/null') {
        file = { oldPath, added: new Set(), removedAfter: new Set() };
        files.set(line.slice(6), file);
      }
    } else if (line.startsWith('@@ ') && file) {
      inHunk = true;
      const [, removed, start, count] = line.match(
        /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/,
      );
      const from = Number(start);
      const n = count === undefined ? 1 : Number(count);
      for (let l = from; l < from + n; l += 1) file.added.add(l);
      // With no lines added, git gives the line before the removal as the start.
      if (removed !== '0' && n === 0) file.removedAfter.add(from);
    }
  }
  return files;
}

/**
 * Functions holding a changed line. A line counts for the innermost functions on it (those with
 * no other function on that line inside them), so an edit inside a nested arrow function marks
 * the arrow function, not the function around it. A removal counts for the innermost functions
 * holding the lines on both sides of it.
 */
export function touchedFunctions(functions, changes) {
  const touched = new Set();
  const mark = (fns, holds) => {
    const around = fns.filter(holds);
    for (const f of around) {
      if (!around.some((g) => g !== f && within(g.loc, f.loc))) touched.add(f);
    }
  };
  for (const [file, fns] of Map.groupBy(functions, (f) => f.file)) {
    const change = changes.get(file);
    if (!change) continue;
    for (const line of change.added) {
      mark(fns, (f) => f.loc.start.line <= line && line <= f.loc.end.line);
    }
    for (const line of change.removedAfter) {
      mark(fns, (f) => f.loc.start.line <= line && line < f.loc.end.line);
    }
  }
  return functions.filter((f) => touched.has(f));
}

/**
 * A head function's complexity on the base: "new" when no base function in its old file has its
 * name, its complexity when the name appears as often on both sides (matched in order), and "?"
 * otherwise. Base functions are { file, name, complexity, loc } under the old path.
 */
export function baseComplexity(fn, headFunctions, baseFunctions, oldPath) {
  const order = (a, b) =>
    a.loc.start.line - b.loc.start.line ||
    a.loc.start.column - b.loc.start.column;
  const same = (fns, file) =>
    fns.filter((f) => f.file === file && f.name === fn.name).sort(order);
  const base = oldPath ? same(baseFunctions, oldPath) : [];
  if (base.length === 0) return 'new';
  const head = same(headFunctions, fn.file);
  return head.length === base.length ? base[head.indexOf(fn)].complexity : '?';
}

const git = (...args) => {
  const r = spawnSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

/** The service functions the branch changes against baseRef's merge base, with base complexity. */
async function changedSinceBase(eslint, functions, baseRef) {
  const mergeBase = git('merge-base', baseRef, 'HEAD').trim();
  const changes = parseDiff(
    git(
      'diff',
      '--unified=0',
      '--no-color',
      '--no-ext-diff',
      '--find-renames',
      `${mergeBase}...HEAD`,
      '--',
      'apps',
      'libs',
    ),
  );
  const touched = touchedFunctions(functions, changes);
  const baseFunctions = [];
  for (const oldPath of new Set(
    touched.map((f) => changes.get(f.file).oldPath),
  )) {
    if (!oldPath) continue;
    const [result] = await eslint.lintText(
      git('show', `${mergeBase}:${oldPath}`),
      { filePath: join(repo, oldPath) },
    );
    // A base file ESLint ignores or cannot parse gives no base scores ("new" or "?").
    if (
      result &&
      !result.messages.some((m) => m.ruleId !== 'crap/complexity')
    ) {
      baseFunctions.push(...functionsIn(result, oldPath));
    }
  }
  return {
    mergeBase,
    functions: touched.map((f) => ({
      fn: f,
      base: baseComplexity(
        f,
        functions,
        baseFunctions,
        changes.get(f.file).oldPath,
      ),
    })),
  };
}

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

const pct = (n) => `${Math.round(n * 100)}%`;

const row = (r) =>
  `| ${r.crap} | ${r.complexity} | ${pct(r.coverage)} | ${r.name.replaceAll('|', '\\|')} | \`${r.file}:${r.line}\` |`;

/** rows: the scored rows; changed (pull requests only): rows the branch touches, with `base`. */
export function markdown({ rows, runs, changed, top = 20 }) {
  const over = (n) => rows.filter((r) => r.crap > n).length;
  const failed = runs.filter((r) => !r.passed);
  const lines = [
    '## CRAP report (services)',
    '',
    'CRAP = complexity² × (1 − coverage)³ + complexity, per function; coverage from the unit and',
    'integration tests. A report only, not a gate. Full list in the `crap-report` artifact.',
    '',
  ];
  if (changed) {
    lines.push('### Functions this pull request adds or changes', '');
    if (changed.length === 0) {
      lines.push(
        'None: the pull request adds or changes no service function.',
        '',
      );
    } else {
      lines.push(
        'Worst first. "Complexity on base" is from the merge base: "new" when the function is not',
        'there, "?" when its name is not unique enough to match.',
        '',
        '| CRAP | Complexity | Coverage | Function | File | Complexity on base |',
        '| --: | --: | --: | --- | --- | --: |',
        ...changed.map((r) => `${row(r)} ${r.base} |`),
        '',
      );
    }
    lines.push('### All services', '');
  }
  lines.push(
    `| Functions | CRAP over 30 | CRAP over 100 |`,
    `| --: | --: | --: |`,
    `| ${rows.length} | ${over(30)} | ${over(100)} |`,
    '',
  );
  if (failed.length > 0) {
    lines.push(
      `**${failed.length} of ${runs.length} test runs failed**, so their coverage may be missing: ${failed.map((r) => `\`${r.config}\``).join(', ')}.`,
      '',
    );
  }
  lines.push(
    `Worst ${Math.min(top, rows.length)}:`,
    '',
    '| CRAP | Complexity | Coverage | Function | File |',
    '| --: | --: | --: | --- | --- |',
    ...rows.slice(0, top).map(row),
    '',
  );
  return lines.join('\n');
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
  const md = markdown({ rows, runs: summary, changed });
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'crap-report.json'),
    `${JSON.stringify({ runs: summary, changed, functions: rows }, null, 2)}\n`,
  );
  writeFileSync(join(out, 'crap-report.md'), md);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
  console.log(`\n${md}`);
  return summary.every((r) => r.passed) ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
