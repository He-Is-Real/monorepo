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
//   node tools/scripts/crap-report.mjs [--out DIR] [--skip-tests]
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
      });
    }
  }
  return rows.sort(
    (a, b) =>
      b.crap - a.crap || a.file.localeCompare(b.file) || a.line - b.line,
  );
}

/** Every function in the service source with its complexity and full location, from ESLint. */
async function complexities() {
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
                message: JSON.stringify([data.name, data.complexity]),
              }),
          },
        }),
      ),
  };
  const eslint = new ESLint({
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
  const results = await eslint.lintFiles([
    'apps/*/src/**/*.{ts,tsx}',
    'libs/*/src/**/*.{ts,tsx}',
  ]);
  const functions = [];
  for (const result of results) {
    for (const m of result.messages) {
      if (m.ruleId !== 'crap/complexity') {
        throw new Error(`${result.filePath}:${m.line}: ${m.message}`);
      }
      const [name, complexity] = JSON.parse(m.message);
      functions.push({
        file: relative(repo, result.filePath),
        name,
        complexity,
        // ESLint columns are 1-based; Istanbul's are 0-based.
        loc: {
          start: { line: m.line, column: m.column - 1 },
          end: { line: m.endLine, column: m.endColumn - 1 },
        },
      });
    }
  }
  return functions;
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

export function markdown({ rows, runs, top = 20 }) {
  const over = (n) => rows.filter((r) => r.crap > n).length;
  const failed = runs.filter((r) => !r.passed);
  const lines = [
    '## CRAP report (services)',
    '',
    'CRAP = complexity² × (1 − coverage)³ + complexity, per function; coverage from the unit and',
    'integration tests. A report only, not a gate. Full list in the `crap-report` artifact.',
    '',
    `| Functions | CRAP over 30 | CRAP over 100 |`,
    `| --: | --: | --: |`,
    `| ${rows.length} | ${over(30)} | ${over(100)} |`,
    '',
  ];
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
    ...rows
      .slice(0, top)
      .map(
        (r) =>
          `| ${r.crap} | ${r.complexity} | ${pct(r.coverage)} | ${r.name.replaceAll('|', '\\|')} | \`${r.file}:${r.line}\` |`,
      ),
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
  const rows = score(await complexities(), coverage);
  const summary = runs.map(({ config, passed }) => ({ config, passed }));
  const md = markdown({ rows, runs: summary });
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'crap-report.json'),
    `${JSON.stringify({ runs: summary, functions: rows }, null, 2)}\n`,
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
