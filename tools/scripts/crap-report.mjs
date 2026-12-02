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
// Ceilings: tools/crap-exceptions.json, a JSON array kept in file order, one entry per function:
//   { "file": "apps/x/src/a.ts", "function": "Async function 'load'", "ceiling": 72,
//     "reason": "why splitting or a test is not worth it here, in plain words",
//     "date": "YYYY-MM-DD" }
// An entry raises that one function's limit from 30 to its ceiling (a number above 30); it never
// lets the function score anything. "function" is the name as this report shows it. When a file
// has several functions of that name, give one entry per function: entries and functions pair up
// in file order, and only when their counts match. A new ceiling is the function's score rounded
// up, never higher. Raise one only when splitting or a test at the right level (AGENTS.md
// "Tests") is not worth it, and say why. The summary warns about an entry with no reason or no
// valid ceiling (it raises nothing), one whose function no longer exists, one whose function now
// scores 30 or under ("remove this exception"), one whose ceiling is above the score rounded up
// ("lower the ceiling": a ceiling only goes down), and a count that does not match.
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
export const THRESHOLD = 30;
const EXCEPTIONS = 'tools/crap-exceptions.json';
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

const ESCAPES = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/**
 * A path as git writes it after `--- ` or `+++ `, without its a/ or b/: C-quoted
 * ("a/caf\303\251.ts", octal bytes of UTF-8) or bare, either way with a tab after it when it
 * holds a space.
 */
export function gitPath(text) {
  const field = text.replace(/\t$/, '');
  if (!field.startsWith('"')) return field.slice(2);
  const bytes = [];
  for (let i = 1; i < field.length - 1; i += 1) {
    if (field[i] !== '\\') {
      bytes.push(...Buffer.from(field[i]));
    } else if (/[0-7]/.test(field[i + 1])) {
      bytes.push(Number.parseInt(field.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(ESCAPES[field[i + 1]]);
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8').slice(2);
}

/**
 * `git diff --unified=0` output → new path → { oldPath, added, removals }: the new-side lines
 * added, and per hunk that removes lines, the old-side lines it removes and the new-side lines
 * just before and after it. A file the diff deletes is left out; a renamed file keeps its old
 * path.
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
      oldPath = line === '--- /dev/null' ? null : gitPath(line.slice(4));
    } else if (!inHunk && line.startsWith('+++ ')) {
      if (line !== '+++ /dev/null') {
        file = { oldPath, added: new Set(), removals: [] };
        files.set(gitPath(line.slice(4)), file);
      }
    } else if (line.startsWith('@@ ') && file) {
      inHunk = true;
      const [oldStart, oldCount, newStart, newCount] = line
        .match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
        .slice(1)
        .map((n) => (n === undefined ? 1 : Number(n)));
      for (let l = newStart; l < newStart + newCount; l += 1) file.added.add(l);
      if (oldCount > 0) {
        // With no lines added, git gives the line before the removal as the start.
        const before = newCount === 0 ? newStart : newStart - 1;
        file.removals.push({
          lines: Array.from({ length: oldCount }, (_, i) => oldStart + i),
          before,
          after: before + newCount + 1,
        });
      }
    }
  }
  return files;
}

/** The innermost of fns holding a line: those with no other function holding it inside them. */
const innermost = (fns, holds) => {
  const around = fns.filter(holds);
  return around.filter(
    (f) => !around.some((g) => g !== f && within(g.loc, f.loc)),
  );
};
const onLine = (line) => (f) =>
  f.loc.start.line <= line && line <= f.loc.end.line;

/**
 * fn's counterpart among `to` in file toFile: matched by name and order among functions of that
 * name; null when no function there has the name, undefined when the name appears a different
 * number of times on the two sides.
 */
export function counterpart(fn, from, to, toFile) {
  const order = (a, b) =>
    a.loc.start.line - b.loc.start.line ||
    a.loc.start.column - b.loc.start.column;
  const same = (fns, file) =>
    fns.filter((f) => f.file === file && f.name === fn.name).sort(order);
  const there = same(to, toFile);
  if (there.length === 0) return null;
  const here = same(from, fn.file);
  return here.length === there.length ? there[here.indexOf(fn)] : undefined;
}

/**
 * Functions holding a changed line. An added line counts for the innermost functions on it, so
 * an edit inside a nested arrow function marks the arrow function, not the function around it.
 * A removed line counts the same way on the base (baseFunctions: old path → functions there),
 * carried to the head function of the same name; a function the branch deletes marks nothing.
 * When the base file is unknown or a name does not match one-to-one, a removal counts for the
 * innermost head functions holding the lines on both sides of it.
 */
export function touchedFunctions(
  functions,
  changes,
  baseFunctions = new Map(),
) {
  const touched = new Set();
  for (const [file, fns] of Map.groupBy(functions, (f) => f.file)) {
    const change = changes.get(file);
    if (!change) continue;
    for (const line of change.added) {
      for (const f of innermost(fns, onLine(line))) touched.add(f);
    }
    const base = baseFunctions.get(change.oldPath);
    for (const { lines, before, after } of change.removals) {
      const there = base
        ? [...new Set(lines.flatMap((l) => innermost(base, onLine(l))))].map(
            (f) => counterpart(f, base, fns, file),
          )
        : [undefined];
      if (there.includes(undefined)) {
        const holds = (f) =>
          f.loc.start.line <= before && after <= f.loc.end.line;
        for (const f of innermost(fns, holds)) touched.add(f);
      }
      for (const f of there) if (f) touched.add(f);
    }
  }
  return functions.filter((f) => touched.has(f));
}

/**
 * A head function's complexity on the base (see counterpart): a number, "new" or "?".
 * baseFunctions is undefined when the base file could not be read.
 */
export function baseComplexity(fn, headFunctions, baseFunctions, oldPath) {
  if (!oldPath) return 'new';
  if (!baseFunctions) return '?';
  const there = counterpart(fn, headFunctions, baseFunctions, oldPath);
  return there === null ? 'new' : (there?.complexity ?? '?');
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
  // Each changed file's functions on the base, under its old path. A base file ESLint ignores
  // or cannot parse is left out: its removals fall back to the head lines around them.
  const baseFunctions = new Map();
  for (const { oldPath } of changes.values()) {
    if (!oldPath || !/\.tsx?$/.test(oldPath) || baseFunctions.has(oldPath)) {
      continue;
    }
    const [result] = await eslint.lintText(
      git('show', `${mergeBase}:${oldPath}`),
      { filePath: join(repo, oldPath) },
    );
    if (
      result &&
      !result.messages.some((m) => m.ruleId !== 'crap/complexity')
    ) {
      baseFunctions.set(oldPath, functionsIn(result, oldPath));
    }
  }
  const touched = touchedFunctions(functions, changes, baseFunctions);
  return {
    mergeBase,
    functions: touched.map((f) => ({
      fn: f,
      base: baseComplexity(
        f,
        functions,
        baseFunctions.get(changes.get(f.file).oldPath),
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
const cell = (text) => String(text).replaceAll('|', '\\|');

/**
 * The exceptions file's text → { entries, problems }. An entry needs a file and a function; one
 * with no reason, or a ceiling that is not a number above the threshold, raises nothing. A
 * missing or malformed date is a problem only.
 */
export function readExceptions(text, threshold = THRESHOLD) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    return {
      entries: [],
      problems: [`it is not valid JSON (${error.message})`],
    };
  }
  if (!Array.isArray(list)) {
    return { entries: [], problems: ['it must be a JSON array of entries'] };
  }
  const entries = [];
  const problems = [];
  list.forEach((entry, i) => {
    const at = `entry ${i + 1}`;
    if (
      typeof entry?.file !== 'string' ||
      typeof entry?.function !== 'string'
    ) {
      problems.push(`${at} needs a "file" and a "function"`);
      return;
    }
    const what = `${at} (\`${entry.file}\` ${entry.function})`;
    const bad = [];
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      bad.push('has no reason');
    }
    if (!Number.isFinite(entry.ceiling) || entry.ceiling <= threshold) {
      bad.push(`needs a "ceiling", a number above ${threshold}`);
    }
    if (bad.length > 0) {
      problems.push(`${what} ${bad.join(' and ')}, so it raises nothing`);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date ?? '')) {
      problems.push(`${what} needs a "date" as YYYY-MM-DD`);
    }
    entries.push({ ...entry, reason: entry.reason.trim(), what });
  });
  return { entries, problems };
}

/**
 * Scored rows and exception entries → { ceilings: row → { ceiling, reason }, problems }.
 * Entries and rows of one file and name pair up in file order, and only when their counts match.
 * A ceiling above the score rounded up is a problem: it should come down to that score, so a
 * ceiling only ever goes down.
 */
export function applyExceptions(rows, entries, threshold = THRESHOLD) {
  const ceilings = new Map();
  const problems = [];
  const id = (file, name) => `${file}\0${name}`;
  const rowsBy = Map.groupBy(rows, (r) => id(r.file, r.name));
  for (const [key, group] of Map.groupBy(entries, (e) =>
    id(e.file, e.function),
  )) {
    const found = (rowsBy.get(key) ?? []).toSorted(
      (a, b) => a.line - b.line || a.column - b.column,
    );
    if (found.length === 0) {
      for (const e of group) {
        problems.push(
          `${e.what}: no such function any more; remove this exception`,
        );
      }
      continue;
    }
    if (found.length !== group.length) {
      problems.push(
        `${group[0].what}: ${group.length} entries for ${found.length} functions of that name; give one entry per function, in file order`,
      );
      continue;
    }
    group.forEach((e, i) => {
      const r = found[i];
      if (r.crap <= threshold) {
        problems.push(
          `${e.what}: scores ${r.crap}, ${threshold} or under; remove this exception`,
        );
        return;
      }
      ceilings.set(r, { ceiling: e.ceiling, reason: e.reason });
      if (Math.ceil(r.crap) < e.ceiling) {
        problems.push(
          `${e.what}: scores ${r.crap}, under its ceiling of ${e.ceiling}; lower the ceiling to ${Math.ceil(r.crap)}`,
        );
      }
    });
  }
  return { ceilings, problems };
}

/** The most a row may score without a warning: its own ceiling, else the threshold. */
const limit = (r, threshold) => r.exception?.ceiling ?? threshold;
const warned = (r, threshold) => r.crap > limit(r, threshold);
const overWhat = (r, threshold) =>
  r.exception ? `its ceiling of ${r.exception.ceiling}` : threshold;

const escapeData = (s) =>
  s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (s) =>
  escapeData(s).replaceAll(':', '%3A').replaceAll(',', '%2C');

/** GitHub warning annotations for the changed rows over their ceiling (or the threshold). */
export function annotations(changed, threshold = THRESHOLD) {
  return changed
    .filter((r) => warned(r, threshold))
    .map((r) => {
      const ceiling = r.exception
        ? `, over its ceiling of ${r.exception.ceiling}`
        : '';
      const message = `${r.name}: complexity ${r.complexity}, coverage ${pct(r.coverage)}${ceiling}. Split it, test it at the right level, or raise its ceiling with a reason`;
      return `::warning file=${escapeProperty(r.file)},line=${r.line},title=${escapeProperty(`CRAP ${r.crap}`)}::${escapeData(message)}`;
    });
}

const row = (r) =>
  `| ${r.crap} | ${r.complexity} | ${pct(r.coverage)} | ${cell(r.name)} | \`${r.file}:${r.line}\` |`;
const note = (r, threshold) => {
  const over = warned(r, threshold) ? `**over ${overWhat(r, threshold)}**` : '';
  if (!r.exception) return over;
  const ceiling = `ceiling ${r.exception.ceiling}: ${cell(r.exception.reason)}`;
  return over ? `${over}; ${ceiling}` : ceiling;
};
const warning = (count, threshold) =>
  `**⚠️ ${count} over ${threshold} (or over their own ceiling).** For each: split it, test it at the right level, or raise its ceiling with a reason in \`${EXCEPTIONS}\`.`;

/**
 * rows: the scored rows, with `exception` ({ ceiling, reason }) where one applies; changed (pull
 * requests only): rows the branch touches, with `base`; problems: the exceptions file's.
 */
export function markdown({
  rows,
  runs,
  changed,
  problems = [],
  threshold = THRESHOLD,
  top = 20,
}) {
  const over = (n) => rows.filter((r) => r.crap > n).length;
  const failed = runs.filter((r) => !r.passed);
  const lines = [
    '## CRAP report (services)',
    '',
    'CRAP = complexity² × (1 − coverage)³ + complexity, per function; coverage from the unit and',
    `integration tests. A score over ${threshold}, or over the function's own ceiling in`,
    `\`${EXCEPTIONS}\`, is a warning, never a failure. Full list in the \`crap-report\` artifact.`,
    '',
  ];
  if (problems.length > 0) {
    lines.push(
      `### Problems in \`${EXCEPTIONS}\``,
      '',
      ...problems.map((p) => `- ⚠️ ${p}`),
      '',
    );
  }
  if (changed) {
    lines.push('### Functions this pull request adds or changes', '');
    if (changed.length === 0) {
      lines.push(
        'None: the pull request adds or changes no service function.',
        '',
      );
    } else {
      const count = changed.filter((r) => warned(r, threshold)).length;
      lines.push(
        count === 0
          ? `None over ${threshold} or over its own ceiling.`
          : warning(count, threshold),
        '',
        'Worst first. "Complexity on base" is from the merge base: "new" when the function is not',
        'there, "?" when its name is not unique enough to match.',
        '',
        '| CRAP | Complexity | Coverage | Function | File | Complexity on base | Note |',
        '| --: | --: | --: | --- | --- | --: | --- |',
        ...changed.map((r) => `${row(r)} ${r.base} | ${note(r, threshold)} |`),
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
  const flagged = rows.filter((r) => warned(r, threshold));
  if (flagged.length === 0) {
    lines.push(`None over ${threshold} or over its own ceiling.`, '');
  } else {
    lines.push(
      warning(flagged.length, threshold),
      '',
      '| CRAP | Complexity | Coverage | Function | File | Note |',
      '| --: | --: | --: | --- | --- | --- |',
      ...flagged.map((r) => `${row(r)} ${note(r, threshold)} |`),
      '',
    );
  }
  lines.push(
    `Worst ${Math.min(top, rows.length)}:`,
    '',
    '| CRAP | Complexity | Coverage | Function | File | Note |',
    '| --: | --: | --: | --- | --- | --- |',
    ...rows.slice(0, top).map((r) => `${row(r)} ${note(r, threshold)} |`),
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
  const { entries, problems: fileProblems } = existsSync(join(repo, EXCEPTIONS))
    ? readExceptions(readFileSync(join(repo, EXCEPTIONS), 'utf8'))
    : { entries: [], problems: [] };
  const { ceilings, problems: matchProblems } = applyExceptions(rows, entries);
  for (const [r, exception] of ceilings) r.exception = exception;
  const problems = [...fileProblems, ...matchProblems];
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
    for (const line of annotations(changed)) console.log(line);
  }
  const md = markdown({ rows, runs: summary, changed, problems });
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'crap-report.json'),
    `${JSON.stringify({ threshold: THRESHOLD, runs: summary, problems, changed, functions: rows }, null, 2)}\n`,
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
