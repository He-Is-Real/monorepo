// The risk register's links into the code and its reviews: the "risk: RISK-NNN" markers, checked both
// ways against the register, and when an entry's review falls due. Used by docs-check.mjs,
// since-base.mjs, pr-risk-line.mjs and risk-hook.mjs; the register itself is read in risks.mjs.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  REVIEW_TICKET,
  RISKS,
  checkRisks,
  isDate,
  links,
  value,
} from './risks.mjs';

// --- Markers in the code ------------------------------------------------------------------------

export const TEST_FILE =
  /\.(?:spec|int-spec|compat-spec|scale-spec|test|e2e|behaviour|developer)\.(?:[cm]?[jt]sx?)$/;
// "risk: RISK-001" after a comment opener of any common syntax: //, #, --, /*, *, <!--, ;
const COMMENT_MARKER =
  /(?:\/\/|#|--|\/\*+|^\s*\*|<!--|;)\s*risk: (RISK-\d{3})\b/gm;
// A test name ending in a bracket that names the risk: it('…keeps the old file (RISK-001)', …).
const TEST_NAME_END = /\(([^()'"`\n]*)\)\s*['"`]/g;

// Files that never hold real markers: the reference (it names risks in prose) and these scripts'
// own tests and fixtures, which hold sample markers.
const NOT_CODE = /^docs\/|^tools\/scripts\/tests\//;

/** The risk ids a file's text marks: comment markers anywhere, and test names in test files. */
export function markersIn(file, text) {
  const ids = new Set();
  if (NOT_CODE.test(file)) return ids;
  for (const m of text.matchAll(COMMENT_MARKER)) ids.add(m[1]);
  if (TEST_FILE.test(file))
    for (const m of text.matchAll(TEST_NAME_END))
      for (const id of m[1].match(/\bRISK-\d{3}\b/g) ?? []) ids.add(id);
  return ids;
}

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'out-tsc',
  'coverage',
  'tmp',
  '.git',
  '.nx',
  '.next',
]);
const MAX_BYTES = 512 * 1024;

// Tracked and new (not ignored) files; outside a git checkout, every file under root.
const listFiles = (root) => {
  try {
    return execFileSync(
      'git',
      [
        '-C',
        root,
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
      .split('\0')
      .filter(Boolean);
  } catch {
    const walk = (rel) =>
      readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : walk(p);
        return e.isFile() ? [p] : [];
      });
    return walk('');
  }
};

/** Every marker in the code: file -> Set(risk ids). */
export function markerIndex(root) {
  const index = new Map();
  for (const file of listFiles(root)) {
    if (NOT_CODE.test(file)) continue;
    const abs = join(root, file);
    let text;
    try {
      if (statSync(abs).size > MAX_BYTES) continue;
      text = readFileSync(abs, 'utf8');
    } catch {
      continue; // deleted in the working tree, or not readable
    }
    if (text.includes('\0')) continue;
    const ids = markersIn(file, text);
    if (ids.size) index.set(file, ids);
  }
  return index;
}

/** The register's own checks (risks.mjs), then its markers, which are all orphans when the file is
 * missing; returns the register, if there is one. */
export function checkRiskRegister(context) {
  const register = checkRisks(context);
  checkMarkers({ ...context, register: register ?? { entries: [] } });
  return register;
}

// Markers both ways: a marker names a live entry, and each code path a live entry links holds a
// marker for it. Directories and paths under docs/ in Links are not checked for markers: a
// directory has no one file the marker belongs in, and docs/ names risks in prose.
export function checkMarkers({ root, register, fail }) {
  const byId = new Set(register.entries.map((e) => e.id));
  const index = markerIndex(root);
  for (const [file, ids] of index)
    for (const id of ids) {
      if (!byId.has(id))
        fail(
          file,
          `marker names ${id}, which has no entry in ${RISKS}; fix the id, or remove the marker when the entry was deleted`,
        );
    }
  for (const e of register.entries) {
    for (const item of links(e)) {
      if (item.startsWith('docs/') || !existsSync(join(root, item))) continue;
      if (statSync(join(root, item)).isDirectory()) continue;
      if (NOT_CODE.test(item) || index.get(item)?.has(e.id)) continue;
      fail(
        `${RISKS}:${e.fields.get('Links').line}: ${e.id}`,
        `Links names ${item}, which holds no marker for ${e.id}; add the comment "risk: ${e.id}" beside the code it is about, or end a test's name with "(${e.id})"`,
      );
    }
  }
}

// --- Reviews that fall due ----------------------------------------------------------------------

/**
 * The date an entry's review fell due, or undefined when it is not due. A dated review is due
 * once the date has passed; a ticket review once a merged pull request closed the ticket
 * (closedOn: ticket number -> date). Either is cleared by a Last reviewed on or after that date.
 */
export function reviewDue(entry, { today, closedOn }) {
  const review = value(entry, 'Review');
  const reviewed = value(entry, 'Last reviewed');
  let due;
  if (isDate(review) && review < today) due = review;
  const t = review.match(REVIEW_TICKET);
  if (t && closedOn.has(t[1])) due = closedOn.get(t[1]);
  if (!due || reviewed >= due) return undefined;
  return due;
}

/** Ticket number -> the latest date a commit in `rev`'s history said "Closes He-Is-Real/project#N". */
export function closedTickets(root, rev) {
  const closed = new Map();
  let log = '';
  try {
    log = execFileSync(
      'git',
      [
        '-C',
        root,
        'log',
        rev,
        '-i',
        '--grep=Closes He-Is-Real/project#',
        '--format=%cs%x1f%B%x1e',
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64e6,
      },
    );
  } catch {
    return closed;
  }
  for (const commit of log.split('\x1e')) {
    const [date, body = ''] = commit.trim().split('\x1f');
    for (const m of body.matchAll(/^\s*Closes He-Is-Real\/project#(\d+)\b/gim))
      if (!closed.has(m[1]) || closed.get(m[1]) < date) closed.set(m[1], date);
  }
  return closed;
}
