// The behaviour-coverage.md report that test-links.mjs writes with TEST_LINKS_REPORT_DIR set: each
// behaviour is one table row of three cells, whatever its text or its tests' names hold.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../test-links.mjs', import.meta.url));
const good = fileURLToPath(
  new URL('./fixtures/docs-check/good', import.meta.url),
);

// The cells of a GitHub table row: split at each pipe not escaped by a backslash, where `\\` is
// an escaped backslash (so the pipe after it ends the cell).
const cells = (row) => {
  const out = [''];
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\') out[out.length - 1] += row[i] + (row[++i] ?? '');
    else if (row[i] === '|') out.push('');
    else out[out.length - 1] += row[i];
  }
  return out.slice(1, -1).map((c) => c.trim());
};

test('a test name with a backslash before a pipe stays in its own cell', () => {
  const root = mkdtempSync(join(tmpdir(), 'test-links-'));
  try {
    cpSync(good, join(root, 'repo'), { recursive: true });
    mkdirSync(join(root, 'repo/apps/web/e2e'), { recursive: true });
    writeFileSync(
      join(root, 'repo/apps/web/e2e/cards.e2e.ts'),
      "test('a badge \\\\| still one cell (REQ-BRW-001)', () => {});\n",
    );
    const env = { ...process.env, TEST_LINKS_REPORT_DIR: join(root, 'out') };
    delete env.GITHUB_STEP_SUMMARY;
    const r = spawnSync(
      process.execPath,
      [script, '--root', join(root, 'repo')],
      { encoding: 'utf8', env },
    );
    assert.equal(r.status, 0, r.stderr);
    const row = readFileSync(join(root, 'out/behaviour-coverage.md'), 'utf8')
      .split('\n')
      .find((line) => line.startsWith('| REQ-BRW-001 '));
    assert.ok(row, 'no row for REQ-BRW-001');
    const [id, , tests] = cells(row);
    assert.equal(cells(row).length, 3, row);
    assert.equal(id, 'REQ-BRW-001');
    assert.equal(
      tests,
      'apps/web/e2e/cards.e2e.ts › a badge \\\\\\| still one cell (REQ-BRW-001)',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
