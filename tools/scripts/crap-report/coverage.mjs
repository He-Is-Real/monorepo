// The CRAP sums (see ../crap-report.mjs): the formula, Istanbul coverage merged across runs, and
// each function's own statements scored.
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../..', import.meta.url));

export const crap = (complexity, coverage) =>
  complexity ** 2 * (1 - coverage) ** 3 + complexity;

const key = ({ start, end }) =>
  `${start.line}:${start.column}:${end.line}:${end.column}`;
const before = (a, b) =>
  a.line < b.line || (a.line === b.line && a.column <= b.column);
export const within = (inner, outer) =>
  before(outer.start, inner.start) && before(inner.end, outer.end);

/** Istanbul coverage objects (one per run, by absolute or repository path) → file → statement key → { loc, covered }. */
export function mergeCoverage(runs) {
  const files = new Map();
  for (const run of runs) {
    for (const [path, data] of Object.entries(run)) {
      const file = relative(repo, resolve(repo, path));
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
