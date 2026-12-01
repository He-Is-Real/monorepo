// The CRAP report's sums (tools/scripts/crap-report.mjs): the formula, statements counted for the
// innermost function only, coverage merged across runs, and an unloaded file counted as 0%.
//
//   node --test tools/scripts/tests/crap-report.test.mjs
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crap, markdown, mergeCoverage, score } from '../crap-report.mjs';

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
