// The pull-request section's input (see ../crap-report.mjs): the functions the branch adds or
// changes, from `git diff --unified=0` against the merge base, with their complexity on the base.
// The file kinds (TypeScript, bash) each give a reader for their functions on the base.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { within } from './coverage.mjs';
import { functionsIn, positional } from './functions.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));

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
 * fn's counterpart among `to` in file toFile, by name: null when no function there has the name,
 * undefined when the name is not unique on either side (from: fn's own side) or is positional.
 */
export function counterpart(fn, from, to, toFile) {
  if (positional(fn.name)) return undefined;
  const there = to.filter((f) => f.file === toFile && f.name === fn.name);
  if (there.length === 0) return null;
  const here = from.filter((f) => f.file === fn.file && f.name === fn.name);
  return there.length === 1 && here.length === 1 ? there[0] : undefined;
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

/**
 * The functions the branch changes against baseRef's merge base, with base complexity. paths:
 * where to diff; readBase(oldPath, text): the functions in a file's text on the base, or null
 * when that file is not scored or cannot be parsed (its removals then fall back to the head lines
 * around them).
 */
export async function changedSinceBase(
  functions,
  baseRef,
  { paths, readBase },
) {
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
      ...paths,
    ),
  );
  const baseFunctions = new Map();
  for (const { oldPath } of changes.values()) {
    if (!oldPath || baseFunctions.has(oldPath)) continue;
    const found = await readBase(oldPath, () =>
      git('show', `${mergeBase}:${oldPath}`),
    );
    if (found) baseFunctions.set(oldPath, found);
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

/**
 * The base reader for TypeScript: a base file ESLint ignores or cannot parse gives null. Text is
 * read only for a .ts or .tsx path.
 */
export const typescriptBase = (eslint) => async (oldPath, text) => {
  if (!/\.tsx?$/.test(oldPath)) return null;
  const [result] = await eslint.lintText(text(), {
    filePath: join(repo, oldPath),
  });
  if (!result || result.messages.some((m) => m.ruleId !== 'crap/complexity')) {
    return null;
  }
  return functionsIn(result, oldPath);
};
