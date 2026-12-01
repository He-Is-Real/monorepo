// docs-check's checks against the merge base with --base (CI on pull requests): changed tagged
// rules need a live register row, and ids never go down or come back.
import { execFileSync } from 'node:child_process';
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

/** Both checks, in this order; `context` holds what the main script has read of the current files. */
export function checkSinceBase(context) {
  checkChangedRules(context);
  checkIdsNeverReused(context);
}
