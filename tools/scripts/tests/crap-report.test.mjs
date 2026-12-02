// The CRAP report's sums (tools/scripts/crap-report.mjs): the formula, statements counted for the
// innermost function only, coverage merged across runs, and an unloaded file counted as 0%. Then
// the pull-request section: a real `git diff --unified=0` in a scratch repository mapped to the
// functions it touches, and the complexity on the base. Then the warnings: over 30 or over a
// function's own ceiling, the annotations, and the exceptions file's checks.
//
//   node --test tools/scripts/tests/crap-report.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  annotations,
  applyExceptions,
  baseComplexity,
  crap,
  gitPath,
  markdown,
  mergeCoverage,
  parseDiff,
  readExceptions,
  score,
  touchedFunctions,
} from '../crap-report.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const at = (sl, sc, el, ec) => ({
  start: { line: sl, column: sc },
  end: { line: el, column: ec },
});
// Istanbul's shape, as Vitest's json reporter writes it (absolute paths).
const run = (file, statements) => ({
  [join(repo, file)]: {
    statementMap: Object.fromEntries(statements.map(([loc], i) => [i, loc])),
    s: Object.fromEntries(statements.map(([, hits], i) => [i, hits])),
  },
});

test('CRAP is complexity² × (1 − coverage)³ + complexity', () => {
  assert.equal(crap(5, 0), 30);
  assert.equal(crap(5, 1), 5);
  assert.equal(crap(4, 0.5), 4 * 4 * 0.125 + 4);
});

test('a statement counts for the innermost function; runs merge; a file no run loaded is 0%', () => {
  const outer = {
    file: 'apps/x/src/a.ts',
    name: 'Function outer',
    complexity: 3,
    loc: at(1, 0, 10, 1),
  };
  const inner = {
    file: 'apps/x/src/a.ts',
    name: 'Arrow function',
    complexity: 2,
    loc: at(3, 2, 5, 3),
  };
  const unloaded = {
    file: 'apps/x/src/b.ts',
    name: 'Function b',
    complexity: 2,
    loc: at(1, 0, 3, 1),
  };
  const coverage = mergeCoverage([
    // outer: lines 2 and 8 run, line 9 never; inner: line 4 only in the second run.
    run('apps/x/src/a.ts', [
      [at(2, 2, 2, 9), 1],
      [at(4, 4, 4, 9), 0],
      [at(8, 2, 8, 9), 1],
      [at(9, 2, 9, 9), 0],
    ]),
    run('apps/x/src/a.ts', [[at(4, 4, 4, 9), 2]]),
  ]);
  const rows = score([outer, inner, unloaded], coverage);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by['Function outer'].coverage, 0.667);
  assert.equal(by['Arrow function'].coverage, 1);
  assert.equal(by['Arrow function'].crap, 2);
  assert.equal(by['Function b'].coverage, 0);
  assert.equal(by['Function b'].crap, 6);
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Function b', 'Function outer', 'Arrow function'],
  );
});

test('the summary counts scores over 30 and 100 and names failed runs', () => {
  const row = (crap) => ({
    crap,
    complexity: 1,
    coverage: 0,
    name: 'f',
    file: 'apps/x/src/a.ts',
    line: 1,
  });
  const md = markdown({
    rows: [row(150), row(40), row(3)],
    runs: [
      { config: 'apps/x/vitest.config.mts', passed: false },
      { config: 'libs/y/vitest.config.mts', passed: true },
    ],
  });
  assert.match(md, /\| 3 \| 2 \| 1 \|/);
  assert.match(md, /1 of 2 test runs failed.*apps\/x\/vitest\.config\.mts/);
});

/** `git diff --unified=0` from files `before` to files `after`, in a scratch repository. */
function diff(before, after) {
  const dir = mkdtempSync(join(tmpdir(), 'crap-diff-'));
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
        ...args,
      ],
      { cwd: dir, encoding: 'utf8' },
    );
  const write = (files) => {
    rmSync(join(dir, 'src'), { recursive: true, force: true });
    mkdirSync(join(dir, 'src'));
    for (const [file, text] of Object.entries(files)) {
      writeFileSync(join(dir, file), text);
    }
    git('add', '--all');
    git('commit', '--quiet', '--allow-empty', '-m', 'x');
  };
  try {
    git('init', '--quiet');
    write(before);
    write(after);
    return git(
      'diff',
      '--unified=0',
      '--no-color',
      '--find-renames',
      'HEAD~1...HEAD',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const lines = (...l) => `${l.join('\n')}\n`;
const fn = (file, name, sl, el, complexity = 1) => ({
  file,
  name,
  complexity,
  loc: at(sl, 0, el, 1),
});
// Long enough that git sees the edited copy as a rename.
const helpers = (n) =>
  lines(
    'export function one() {',
    '  const a = 1;',
    '  const b = 2;',
    '  const c = 3;',
    '  return a + b + c;',
    '}',
    '',
    'export function two() {',
    `  return ${n};`,
    '}',
  );

test('a diff marks the functions it edits or adds, the innermost only, across a rename', () => {
  const changes = parseDiff(
    diff(
      {
        'src/a.ts': lines(
          'export function edited(x) {', // 1
          '  return x + 1;',
          '}',
          '',
          'export function deleted() {', // 5
          '  return 0;',
          '}',
          '',
          'export function outer() {', // 9
          '  return [1, 2].map((n) => {',
          '    return n * 2;',
          '  });',
          '}',
          '',
          'export function untouched() {', // 15
          '  return 1;',
          '}',
        ),
        'src/old.ts': helpers(1),
      },
      {
        'src/a.ts': lines(
          'export function edited(x) {', // 1
          '  return x + 2;',
          '}',
          '',
          'export function outer() {', // 5
          '  return [1, 2].map((n) => {',
          '    return n * 3;',
          '  });',
          '}',
          '',
          'export function untouched() {', // 11
          '  return 1;',
          '}',
          '',
          'export function added() {', // 15
          '  return 1;',
          '}',
        ),
        'src/new.ts': helpers(2),
      },
    ),
  );
  assert.deepEqual([...changes.keys()].sort(), ['src/a.ts', 'src/new.ts']);
  assert.equal(changes.get('src/a.ts').oldPath, 'src/a.ts');
  assert.equal(changes.get('src/new.ts').oldPath, 'src/old.ts');

  const head = [
    fn('src/a.ts', "Function 'edited'", 1, 3),
    fn('src/a.ts', "Function 'outer'", 5, 9),
    fn('src/a.ts', 'Arrow function', 6, 8),
    fn('src/a.ts', "Function 'untouched'", 11, 13),
    fn('src/a.ts', "Function 'added'", 15, 17),
    fn('src/new.ts', "Function 'one'", 1, 6),
    fn('src/new.ts', "Function 'two'", 8, 10),
  ];
  assert.deepEqual(
    touchedFunctions(head, changes).map((f) => `${f.file} ${f.name}`),
    [
      "src/a.ts Function 'edited'",
      'src/a.ts Arrow function',
      "src/a.ts Function 'added'",
      "src/new.ts Function 'two'",
    ],
  );
});

test('a removal inside a function marks it; one between functions marks neither', () => {
  const changes = parseDiff(
    diff(
      {
        'src/a.ts': lines(
          'export function a() {',
          '  const x = 1;',
          '  return 1;',
          '}',
          'export function gone() {',
          '  return 0;',
          '}',
          'export function b() {',
          '  return 2;',
          '}',
        ),
      },
      {
        'src/a.ts': lines(
          'export function a() {', // 1
          '  return 1;',
          '}',
          'export function b() {', // 4
          '  return 2;',
          '}',
        ),
      },
    ),
  );
  const head = [
    fn('src/a.ts', "Function 'a'", 1, 3),
    fn('src/a.ts', "Function 'b'", 4, 6),
  ];
  // Without the base file, then with it: the deleted function has no head counterpart.
  const base = new Map([
    [
      'src/a.ts',
      [
        fn('src/a.ts', "Function 'a'", 1, 4),
        fn('src/a.ts', "Function 'gone'", 5, 7),
        fn('src/a.ts', "Function 'b'", 8, 10),
      ],
    ],
  ]);
  for (const known of [undefined, base]) {
    assert.deepEqual(
      touchedFunctions(head, changes, known).map((f) => f.name),
      ["Function 'a'"],
    );
  }
});

test('the complexity on the base: matched by name and order, "new", or "?"', () => {
  const head = [
    fn('src/new.ts', "Function 'kept'", 1, 3, 4),
    fn('src/new.ts', "Function 'added'", 5, 7, 2),
    fn('src/new.ts', 'Arrow function', 8, 8, 1),
    fn('src/new.ts', 'Arrow function', 9, 9, 3),
    fn('src/new.ts', 'Arrow function', 10, 10, 1),
  ];
  const base = [
    fn('src/old.ts', "Function 'kept'", 1, 3, 6),
    fn('src/old.ts', 'Arrow function', 8, 8, 1),
    fn('src/old.ts', 'Arrow function', 9, 9, 5),
  ];
  const on = (f, oldPath = 'src/old.ts') =>
    baseComplexity(f, head, base, oldPath);
  assert.equal(on(head[0]), 6);
  assert.equal(on(head[1]), 'new');
  assert.equal(on(head[3]), '?');
  assert.equal(on(head[0], null), 'new');
});

test('on a pull request the changed functions come first, or one line when there are none', () => {
  const r = {
    crap: 30,
    complexity: 5,
    coverage: 0,
    name: "Function 'f'",
    file: 'apps/x/src/a.ts',
    line: 3,
    column: 0,
  };
  const runs = [{ config: 'apps/x/vitest.config.mts', passed: true }];
  const md = markdown({ rows: [r], runs, changed: [{ ...r, base: 'new' }] });
  assert.ok(
    md.indexOf('Functions this pull request adds or changes') <
      md.indexOf('Worst 1'),
  );
  assert.match(
    md,
    /\| 30 \| 5 \| 0% \| Function 'f' \| `apps\/x\/src\/a\.ts:3` \| new \|/,
  );
  assert.match(
    markdown({ rows: [r], runs, changed: [] }),
    /None: the pull request adds or changes no service function\./,
  );
  assert.doesNotMatch(markdown({ rows: [r], runs }), /pull request/);
});

test('a hunk that removes and adds lines marks the function its removed lines were in', () => {
  // The guard in outer goes and the callback on its .map() line changes: one hunk.
  const changes = parseDiff(
    diff(
      {
        'src/a.ts': lines(
          'export function outer(xs) {', // 1
          '  if (!xs) return [];',
          '  return xs.map((x) => x + 1);',
          '}',
          'export function other() {', // 5
          '  return 1;',
          '}',
        ),
      },
      {
        'src/a.ts': lines(
          'export function outer(xs) {', // 1
          '  return xs.map((x) => x + 2);',
          '}',
          'export function other() {', // 4
          '  return 1;',
          '}',
        ),
      },
    ),
  );
  const base = new Map([
    [
      'src/a.ts',
      [
        fn('src/a.ts', "Function 'outer'", 1, 4, 2),
        { ...fn('src/a.ts', 'Arrow function', 3, 3), loc: at(3, 16, 3, 28) },
        fn('src/a.ts', "Function 'other'", 5, 7),
      ],
    ],
  ]);
  const head = [
    fn('src/a.ts', "Function 'outer'", 1, 3, 1),
    { ...fn('src/a.ts', 'Arrow function', 2, 2), loc: at(2, 16, 2, 28) },
    fn('src/a.ts', "Function 'other'", 4, 6),
  ];
  const names = (fns) => fns.map((f) => f.name);
  assert.deepEqual(names(touchedFunctions(head, changes, base)), [
    "Function 'outer'",
    'Arrow function',
  ]);

  // Only the callback changes: the removed line was the arrow function's on the base too.
  const callbackOnly = parseDiff(
    diff(
      {
        'src/a.ts': lines(
          'export function outer(xs) {',
          '  return xs.map((x) => x + 1);',
          '}',
        ),
      },
      {
        'src/a.ts': lines(
          'export function outer(xs) {',
          '  return xs.map((x) => x + 2);',
          '}',
        ),
      },
    ),
  );
  const one = (name, sl, el, loc) => ({ ...fn('src/a.ts', name, sl, el), loc });
  const fns = [
    one("Function 'outer'", 1, 3, at(1, 0, 3, 1)),
    one('Arrow function', 2, 2, at(2, 16, 2, 28)),
  ];
  assert.deepEqual(
    names(touchedFunctions(fns, callbackOnly, new Map([['src/a.ts', fns]]))),
    ['Arrow function'],
  );
});

test('paths with a space or a non-ASCII character keep their functions', () => {
  const files = ['src/café x.ts', 'src/café.ts', 'src/my file.ts'];
  const changes = parseDiff(
    diff(
      Object.fromEntries(files.map((f) => [f, helpers(1)])),
      Object.fromEntries(files.map((f) => [f, helpers(2)])),
    ),
  );
  assert.deepEqual([...changes.keys()].sort(), files);
  for (const file of files) assert.equal(changes.get(file).oldPath, file);
  const head = files.map((file) => fn(file, "Function 'two'", 8, 10));
  assert.equal(touchedFunctions(head, changes).length, 3);
  assert.equal(gitPath('"b/a\\"b\\tc.ts"'), 'a"b\tc.ts');
});

const scored = (
  crap,
  name = "Function 'f'",
  line = 1,
  file = 'apps/x/src/a.ts',
) => ({
  crap,
  complexity: 7,
  coverage: 0.25,
  name,
  file,
  line,
  column: 0,
});
const entry = (fields) => ({
  file: 'apps/x/src/a.ts',
  function: "Function 'f'",
  ceiling: 60,
  reason: 'a developer-run tool',
  date: '2026-12-02',
  ...fields,
});
const apply = (rows, entries) => {
  const read = readExceptions(JSON.stringify(entries));
  const applied = applyExceptions(rows, read.entries);
  for (const [r, e] of applied.ceilings) r.exception = e;
  return [...read.problems, ...applied.problems];
};

test('over 30 warns with an annotation; 30 does not; a ceiling moves the line for that function only', () => {
  const at30 = scored(30, "Function 'a'", 1);
  const over = scored(30.1, "Function 'b'", 5, 'apps/x/src/odd, name:1.ts');
  const under = scored(56, "Function 'f'", 9);
  const above = scored(57, "Function 'f'", 20);
  apply(
    [at30, over, under, above],
    [entry({ ceiling: 56 }), entry({ ceiling: 56 })],
  );
  // Workflow commands escape % as %25 (GitHub shows "25%"), and , and : in a property.
  assert.deepEqual(annotations([at30, over, under, above]), [
    "::warning file=apps/x/src/odd%2C name%3A1.ts,line=5,title=CRAP 30.1::Function 'b': complexity 7, coverage 25%25. Split it, test it at the right level, or raise its ceiling with a reason",
    "::warning file=apps/x/src/a.ts,line=20,title=CRAP 57::Function 'f': complexity 7, coverage 25%25, over its ceiling of 56. Split it, test it at the right level, or raise its ceiling with a reason",
  ]);
});

test('the summary lists every warned function, past the 10 annotations GitHub shows', () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    scored(40 + i, `Function 'f${i}'`, i + 1),
  );
  const kept = scored(70, "Function 'f'", 50);
  apply([...rows, kept], [entry({ ceiling: 70 })]);
  const runs = [{ config: 'apps/x/vitest.config.mts', passed: true }];
  const all = [...rows, kept];
  for (const md of [
    markdown({
      rows: all,
      runs,
      changed: all.map((r) => ({ ...r, base: 'new' })),
    }),
    markdown({ rows: all, runs }),
  ]) {
    assert.match(md, /⚠️ 12 over 30/);
    for (let i = 0; i < 12; i += 1)
      assert.match(md, new RegExp(`Function 'f${i}'`));
    assert.match(md, /ceiling 70: a developer-run tool/);
  }
  assert.equal(annotations(all).length, 12);
});

test('the exceptions file: each entry needs a reason and a ceiling above 30', () => {
  const problems = readExceptions(
    JSON.stringify([
      entry({ reason: ' ' }),
      entry({ ceiling: undefined }),
      entry({ ceiling: '60' }),
      entry({ ceiling: 30 }),
      entry({ date: 'today' }),
      { reason: 'x' },
    ]),
  );
  assert.equal(problems.entries.length, 1);
  assert.deepEqual(problems.problems, [
    "entry 1 (`apps/x/src/a.ts` Function 'f') has no reason, so it raises nothing",
    'entry 2 (`apps/x/src/a.ts` Function \'f\') needs a "ceiling", a number above 30, so it raises nothing',
    'entry 3 (`apps/x/src/a.ts` Function \'f\') needs a "ceiling", a number above 30, so it raises nothing',
    'entry 4 (`apps/x/src/a.ts` Function \'f\') needs a "ceiling", a number above 30, so it raises nothing',
    'entry 5 (`apps/x/src/a.ts` Function \'f\') needs a "date" as YYYY-MM-DD',
    'entry 6 needs a "file" and a "function"',
  ]);
  assert.match(readExceptions('{').problems[0], /not valid JSON/);
  assert.match(readExceptions('{}').problems[0], /JSON array/);
});

test('entries pair with functions by file, name and order; stale entries are reported', () => {
  const first = scored(50, 'Arrow function', 3);
  const second = scored(80, 'Arrow function', 9);
  const low = scored(30, "Function 'low'", 20);
  const lowered = scored(40.2, "Function 'lowered'", 30);
  const exact = scored(40.2, "Function 'exact'", 40);
  const problems = apply(
    [second, first, low, lowered, exact],
    [
      entry({ function: 'Arrow function', ceiling: 50 }),
      entry({ function: 'Arrow function', ceiling: 80 }),
      entry({ function: "Function 'gone'" }),
      entry({ function: "Function 'low'" }),
      entry({ function: "Function 'lowered'", ceiling: 60 }),
      entry({ function: "Function 'exact'", ceiling: 41 }),
      entry({ file: 'apps/x/src/b.ts' }),
    ],
  );
  assert.equal(first.exception.ceiling, 50);
  assert.equal(second.exception.ceiling, 80);
  assert.equal(low.exception, undefined);
  assert.equal(exact.exception.ceiling, 41);
  assert.deepEqual(problems, [
    "entry 3 (`apps/x/src/a.ts` Function 'gone'): no such function any more; remove this exception",
    "entry 4 (`apps/x/src/a.ts` Function 'low'): scores 30, 30 or under; remove this exception",
    "entry 5 (`apps/x/src/a.ts` Function 'lowered'): scores 40.2, under its ceiling of 60; lower the ceiling to 41",
    "entry 7 (`apps/x/src/b.ts` Function 'f'): no such function any more; remove this exception",
  ]);

  // One entry for two functions of that name: which one is meant is unknown, so neither.
  const a = scored(50, 'Arrow function', 3);
  const b = scored(80, 'Arrow function', 9);
  assert.deepEqual(
    apply([a, b], [entry({ function: 'Arrow function', ceiling: 80 })]),
    [
      'entry 1 (`apps/x/src/a.ts` Arrow function): 1 entries for 2 functions of that name; give one entry per function, in file order',
    ],
  );
  assert.equal(b.exception, undefined);
});

test('problems in the exceptions file come first in the summary', () => {
  const md = markdown({
    rows: [scored(3)],
    runs: [],
    problems: ['entry 1 (x) has no reason, so it raises nothing'],
  });
  assert.match(
    md,
    /### Problems in `tools\/crap-exceptions\.json`\n\n- ⚠️ entry 1 \(x\) has no reason/,
  );
  assert.ok(md.indexOf('Problems in') < md.indexOf('| Functions |'));
});
