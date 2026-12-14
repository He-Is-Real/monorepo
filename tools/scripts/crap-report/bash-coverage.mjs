// Bash coverage from bash's own trace (see ../crap-report.mjs, "Bash"): the startup file that
// turns the trace on, the trace files read down to file, line, function and command name, and
// each command of the syntax tree matched to them. A trace holds every value a script expands,
// secrets included: nothing here prints, keeps or returns more of a trace line than those four.
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoPath } from './bash-functions.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const SEP = '\x1f';
const MARK = `${SEP}CRAP${SEP}`;

const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * The file BASH_ENV names while the traced tests run. Every non-interactive bash reads it at
 * start (one started as sh, or in POSIX mode, does not): it opens a trace file of its own in dir
 * and only then turns the trace on, to that file only, with a PS4 that leads each line with the
 * script, the line, the function ("" outside one) between separators. When the file cannot be
 * opened (dir missing or not writable) the trace stays off and the script runs untraced: without
 * BASH_XTRACEFD, set -x would write every value to stderr, which a job log shows. The failed
 * open's own message (it names only the path) goes to /dev/null for that one command.
 */
export function traceStartup(dir) {
  return [
    '# Written by tools/scripts/crap-report.mjs: bash traces into this folder for the CRAP report.',
    `if { exec {__crap_trace_fd}>>${shellQuote(dir)}/"$BASHPID.$RANDOM.trace"; } 2>/dev/null; then`,
    '  BASH_XTRACEFD=$__crap_trace_fd',
    `  PS4=$'+${MARK.replaceAll(SEP, '\\x1f')}'` +
      `'\${BASH_SOURCE[0]-}'$'\\x1f''\${LINENO}'$'\\x1f''\${FUNCNAME[0]-}'$'\\x1f '`,
    '  set -x',
    'fi',
    '',
  ].join('\n');
}

/** The first shell word of a traced command, unquoted as bash's trace quotes it. */
export function firstWord(text) {
  let word = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === ' ') break;
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return word + text.slice(i + 1);
      word += text.slice(i + 1, end);
      i = end;
    } else if (c === '$' && text[i + 1] === "'") {
      let j = i + 2;
      while (j < text.length && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
      word += text.slice(i + 2, j);
      i = j;
    } else if (c === '\\') {
      word += text[i + 1] ?? '';
      i += 1;
    } else {
      word += c;
    }
  }
  return word;
}

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/;

/** A traced command's name: its first word, or for an assignment, the variable. */
export function tracedName(command) {
  const assignment = command.match(ASSIGNMENT);
  return assignment ? assignment[1] : firstWord(command);
}

/**
 * Trace text → [{ path, line, fn, name, assign }], one per marked line (assign: the line is an
 * assignment, name its variable); other lines (a value's own lines, output that is not the
 * trace) are passed over.
 */
export function traceHits(text) {
  const hits = [];
  for (const line of text.split('\n')) {
    const at = line.indexOf(MARK);
    if (at < 0 || !/^\+*$/.test(line.slice(0, at))) continue;
    const [path, number, fn, rest] = line.slice(at + MARK.length).split(SEP);
    if (rest === undefined || !/^\d+$/.test(number)) continue;
    const command = rest.slice(1);
    hits.push({
      path,
      line: Number(number),
      fn,
      name: tracedName(command),
      assign: ASSIGNMENT.test(command),
    });
  }
  return hits;
}

/**
 * Reads, then deletes, every trace file in dir → repository path → [{ line, fn, name }], for the
 * scripts in files only. A relative path is taken from the repository's root, where the tests run.
 */
export function takeTraces(dir, files, root = repo) {
  const byFile = new Map();
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.trace'));
  } catch {
    return byFile;
  }
  for (const name of names) {
    const path = join(dir, name);
    const text = readFileSync(path, 'utf8');
    rmSync(path, { force: true });
    for (const { path: traced, ...hit } of traceHits(text)) {
      const file = repoPath(
        isAbsolute(traced) ? traced : resolve(root, traced),
        files,
        root,
      );
      if (!file) continue;
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file).push(hit);
    }
  }
  return byFile;
}

// Outside any function, FUNCNAME is unset in a script and "source" in a sourced file.
const TOP = new Set(['', 'main', 'source']);
const sameFunction = (hit, fn) => (fn === '' ? TOP.has(hit.fn) : hit.fn === fn);

/**
 * Whether a trace line comes from the command's place: same function, and a line within the
 * command's lines. Inside a command or process substitution bash's line numbers drift (it counts
 * from elsewhere), so there the line is not compared.
 */
export function at(hit, command) {
  if (!sameFunction(hit, command.fn)) return false;
  if (command.inSubstitution) return true;
  return command.loc.start.line <= hit.line && hit.line <= command.loc.end.line;
}

// Compound commands bash traces itself; the tree has no command of theirs (left out of the sums).
const SELF_TRACED = new Set(['for', 'select', 'case']);

// The passes in which trace lines claim commands. A literal name claims a command of that name
// that no other trace line claimed. A trace line no literal name explains belongs to a command
// whose first word is not literal ("$cmd"): it goes to the first such command at its place,
// claimed already or not, so the several names one "$cmd" ran under mark that one command and
// never a later one. A "$cmd" whose line is compared comes before a literal name inside a
// substitution, where the line is not compared and any same-named trace line would fit.
const PASSES = [
  { fits: (hit, c) => c.name === hit.name && !c.inSubstitution },
  {
    fits: (hit, c) => c.name === null && !hit.assign && !c.inSubstitution,
    shared: true,
  },
  { fits: (hit, c) => c.name === hit.name && c.inSubstitution },
  {
    fits: (hit, c) => c.name === null && !hit.assign && c.inSubstitution,
    shared: true,
  },
];

/**
 * Distinct trace lines (function, line, name, kind) and one file's commands → the commands
 * counted as run. Each trace line marks at most one command, the first in source order at its
 * place and of its kind (assignment or not) that a pass allows it (PASSES).
 */
export function claimed(hits, commands) {
  const ordered = [...commands].sort(before);
  const run = new Set();
  let left = hits.filter((h) => !SELF_TRACED.has(h.name));
  for (const { fits, shared } of PASSES) {
    left = left.filter((hit) => {
      const c = ordered.find(
        (command) =>
          (shared || !run.has(command)) &&
          Boolean(command.assign) === hit.assign &&
          fits(hit, command) &&
          at(hit, command),
      );
      if (c) run.add(c);
      return !c;
    });
  }
  return run;
}

const before = (a, b) =>
  a.loc.start.line - b.loc.start.line ||
  a.loc.start.column - b.loc.start.column;

const key = ({ start, end }) =>
  `${start.line}:${start.column}:${end.line}:${end.column}`;

/**
 * Commands (file → commands) and trace hits (file → hits) → coverage as mergeCoverage gives it:
 * file → command key → { loc, covered }, each command one statement, run as claimed() says.
 */
export function bashCoverage(commands, hits) {
  const files = new Map();
  for (const [file, list] of commands) {
    const distinct = new Map(
      (hits.get(file) ?? []).map((h) => [
        `${String(h.line).padStart(7, '0')}\0${h.fn}\0${h.name}\0${h.assign}`,
        h,
      ]),
    );
    const run = claimed(
      [...distinct].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, h]) => h),
      list,
    );
    files.set(
      file,
      new Map(
        list.map((c) => [key(c.loc), { loc: c.loc, covered: run.has(c) }]),
      ),
    );
  }
  return files;
}
