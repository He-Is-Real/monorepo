// docs-check's checks against the merge base with --base (CI on pull requests): changed tagged
// rules need a live register row, ids never go down or come back, and the risk register keeps
// its ids from coming back and holds pull requests that touch a risk due for review.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  closedTickets,
  markerIndex,
  markersIn,
  reviewDue,
} from './risk-markers.mjs';
import { RISKS, parseRisks, readRisks, value } from './risks.mjs';
import {
  REGISTER,
  RULE_ID,
  fenced,
  lf,
  nextIdOf,
  parseRegister,
  termFile,
} from './text.mjs';

// Changed rules and principles: a changed one's tag must have a live register row.
function checkChangedRules({ root, base, read, fail, tagged, registerIds }) {
  const git = (...a) =>
    execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  const mergeBase = git('merge-base', base, 'HEAD').trim();
  // A rule or principle has changed when its full text differs from the base version's (an
  // added, edited or deleted line all count).
  // Lines in fenced code blocks are examples, never the rule itself.
  const block = (lines, id) => {
    const code = fenced(lines);
    const i = lines.findIndex(
      (l, k) =>
        !code[k] && (l.startsWith(`- **${id}** `) || l.startsWith(`## ${id} `)),
    );
    if (i < 0) return undefined;
    const more = lines[i].startsWith('## ')
      ? (l, k) => code[k] || !l.startsWith('## ')
      : (l) => /^\s+\S/.test(l);
    let j = i + 1;
    while (j < lines.length && more(lines[j], j)) j++;
    return lines.slice(i, j).join('\n').trimEnd();
  };
  const baseLines = new Map();
  const before = (file) => {
    if (!baseLines.has(file)) {
      let text = '';
      try {
        text = lf(
          execFileSync('git', ['-C', root, 'show', `${mergeBase}:${file}`], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          }),
        );
      } catch {
        /* a new file */
      }
      baseLines.set(file, text.split('\n'));
    }
    return baseLines.get(file);
  };
  for (const t of tagged) {
    if (block(read(t.file), t.id) === block(before(t.file), t.id)) continue;
    const row = registerIds.get(t.tag);
    // A new tag's row exists only if this change added it.
    if (!row)
      fail(
        `${t.file}:${t.from}`,
        `${t.id} changed: its tag [${t.tag}] has no register row; add the row in this change`,
      );
    else if (/^(withdrawn|replaced by)/.test(row.status))
      fail(
        `${t.file}:${t.from}`,
        `${t.id} changed: its tag [${t.tag}] is ${row.status}; tag it with the decision that approved this change`,
      );
  }
}

// A removed id is never used again: "Next id:" never goes down, an id added since the merge base
// is at or above that prefix's "Next id:" there, and a register row on the merge base stays
// (withdrawn rows keep their row). Compared by prefix, so moving rules between files counts too.
function checkIdsNeverReused({ root, base, fail, ids, nextIds, registerIds }) {
  const git = (...a) =>
    execFileSync('git', ['-C', root, ...a], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const mergeBase = git('merge-base', base, 'HEAD').trim();
  const show = (file) => lf(git('show', `${mergeBase}:${file}`)).split('\n');
  const baseFiles = git(
    'ls-tree',
    '-r',
    '--name-only',
    mergeBase,
    '--',
    'docs/product',
    'docs/system',
    'docs/process/working-agreements.md',
  )
    .split('\n')
    .filter((f) => f.endsWith('.md') && !termFile(f));
  const baseNext = new Map(); // prefix -> { next, num, file }
  const baseIds = new Set();
  const ID_AT = new RegExp(
    String.raw`^(?:- \*\*(${RULE_ID})\*\* |## (PRIN-\d{2}) )`,
  );
  for (const file of baseFiles) {
    const lines = show(file);
    const m = nextIdOf(lines);
    if (m) {
      const was = baseNext.get(m[2]);
      if (!was || Number(m[3]) > was.num)
        baseNext.set(m[2], { next: m[1], num: Number(m[3]), file });
    }
    const code = fenced(lines);
    lines.forEach((l, i) => {
      const id = !code[i] && l.match(ID_AT);
      if (id) baseIds.add(id[1] ?? id[2]);
    });
  }
  // Each file's counter against the highest on the merge base for its prefix, so a second file
  // with the same prefix cannot hide a lowered one.
  for (const now of nextIds) {
    const was = baseNext.get(now.prefix);
    if (was && now.num < was.num)
      fail(
        now.file,
        `"Next id: ${now.next}" is lower than "Next id: ${was.next}" on the merge base; Next id never goes down (a removed id is never used again), set it back to ${was.next} or higher`,
      );
  }
  for (const [id, where] of ids) {
    const prefix = id.replace(/-\d+$/, '');
    const was = baseNext.get(prefix);
    if (!was || baseIds.has(id)) continue;
    if (Number(id.split('-').at(-1)) < was.num)
      fail(
        where,
        `${id} is new since the merge base but below "Next id: ${was.next}" there, so it was used before (a removed id is never used again); take the file's "Next id:" instead`,
      );
  }
  let baseRegister = [];
  try {
    baseRegister = parseRegister(show(REGISTER));
  } catch {
    /* no register on the merge base */
  }
  for (const r of baseRegister)
    if (!registerIds.has(r.id))
      fail(
        REGISTER,
        `register row ${r.id} is on the merge base but gone now; rows are never deleted, put it back and set its status to withdrawn or replaced by <id>`,
      );
}

// --- Shared with pr-risk-line.mjs and risk-approval.mjs ------------------------------------------

/** The merge base of `base` and HEAD. */
export const mergeBaseOf = (root, base) =>
  execFileSync('git', ['-C', root, 'merge-base', base, 'HEAD'], {
    encoding: 'utf8',
  }).trim();

/** A file's text at a commit, or undefined when it has no such file. */
export const showAt = (root, rev, file) => {
  try {
    return lf(
      execFileSync('git', ['-C', root, 'show', `${rev}:${file}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64e6,
      }),
    );
  } catch {
    return undefined;
  }
};

/** Files changed between the merge base and the working tree (committed or not). A rename counts
 * as both paths, and -z keeps unusual names unquoted. */
export const changedFiles = (root, rev) =>
  execFileSync(
    'git',
    ['-C', root, 'diff', '--no-renames', '--name-only', '-z', rev],
    { encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean);

/** The risk register at a commit, parsed; an empty one when the commit has none. */
export const risksAt = (root, rev) => {
  const text = showAt(root, rev, RISKS);
  return text === undefined
    ? { next: undefined, entries: [], badHeadings: [] }
    : parseRisks(text.split('\n'));
};

/** For each risk id, the files whose current or merge-base text marks it, among `files`. */
export const touchedRisks = (root, rev, files) => {
  const touched = new Map();
  for (const file of files) {
    if (file === RISKS || file.startsWith('docs/')) continue;
    let now = '';
    try {
      now = lf(readFileSync(join(root, file), 'utf8'));
    } catch {
      /* deleted */
    }
    const ids = new Set([
      ...markersIn(file, now),
      ...markersIn(file, showAt(root, rev, file) ?? ''),
    ]);
    for (const id of ids) touched.set(id, [...(touched.get(id) ?? []), file]);
  }
  return touched;
};

// A deleted risk's id never comes back: "Next id:" never goes down, and a new entry's id is at or
// above the merge base's "Next id:".
function checkRiskIds({ fail, risks, was }) {
  if (was.next && risks.next && risks.next.num < was.next.num)
    fail(
      RISKS,
      `"Next id: ${risks.next.id}" is lower than "Next id: ${was.next.id}" on the merge base; Next id never goes down, set it back to ${was.next.id} or higher`,
    );
  const old = new Set(was.entries.map((e) => e.id));
  for (const e of risks.entries)
    if (was.next && !old.has(e.id) && e.num < was.next.num)
      fail(
        `${RISKS}:${e.line}`,
        `${e.id} is new since the merge base but below "Next id: ${was.next.id}" there, so it was used before; take the "Next id:" instead`,
      );
  // Only the newest entry's title in "last added" makes a second branch with the same id conflict.
  const added = risks.entries.filter((e) => was.next && !old.has(e.id));
  const newest = Math.max(...added.map((e) => e.num));
  if (added.length && risks.next && risks.next.num !== newest + 1)
    fail(
      `${RISKS}:${risks.next.line}`,
      `"Next id: ${risks.next.id}" skips ids after the newest entry; set it to one above that entry`,
    );
}

// An entry due for review fails a change that touches its marked files or the entry itself, until
// the entry has a Last reviewed on or after the date it fell due. A review due on the merge base
// stays due when only its Review changes. `today` is the day to judge by
// (RISK_REVIEW_TODAY=YYYY-MM-DD sets it, for tests).
function checkDueReviews({ root, fail, risks, was, mergeBase, today }) {
  const changed = changedFiles(root, mergeBase);
  const before = new Map(was.entries.map((e) => [e.id, e]));
  const byTicket = [...risks.entries, ...was.entries].some((e) =>
    /^when project#/.test(e.fields.get('Review')?.value ?? ''),
  );
  const closedOn = byTicket ? closedTickets(root, mergeBase) : new Map();
  const due = risks.entries
    .map((e) => {
      const old = before.get(e.id);
      const owed = old && reviewDue(old, { today, closedOn });
      const stillOwed = owed && value(e, 'Last reviewed') < owed;
      return [e, stillOwed ? owed : reviewDue(e, { today, closedOn })];
    })
    .filter(([, d]) => d);
  if (!due.length) return;
  // A file counts when it marks the risk now or on the merge base (a removed marker too).
  const touched = touchedRisks(root, mergeBase, changed);
  const index = markerIndex(root);
  for (const [e, since] of due) {
    const files = changed.filter(
      (f) => index.get(f)?.has(e.id) || touched.get(e.id)?.includes(f),
    );
    const entryChanged = before.get(e.id)?.text !== e.text;
    if (!files.length && !entryChanged) continue;
    fail(
      `${RISKS}:${e.line}`,
      `${e.id} has been due for review since ${since} and this change touches ${files.length ? files.join(', ') : 'its entry'}; ask the owner to review it, then set a new Review and "Last reviewed: ${today}" in the same pull request (PRIN-17)`,
    );
  }
}

function checkRisksSinceBase({ root, base, fail }) {
  const risks = readRisks(root);
  const mergeBase = mergeBaseOf(root, base);
  if (!risks) {
    if (showAt(root, mergeBase, RISKS) !== undefined)
      fail(
        RISKS,
        'the register is on the merge base but gone now; put it back. With no risks left it keeps its headings and its "Next id:" line, so no id is used twice',
      );
    return;
  }
  const today =
    process.env.RISK_REVIEW_TODAY ?? new Date().toISOString().slice(0, 10);
  const was = risksAt(root, mergeBase);
  checkRiskIds({ fail, risks, was });
  checkDueReviews({ root, fail, risks, was, mergeBase, today });
}

/** All checks, in this order; `context` holds what the main script has read of the current files. */
export function checkSinceBase(context) {
  checkChangedRules(context);
  checkIdsNeverReused(context);
  checkRisksSinceBase(context);
}
