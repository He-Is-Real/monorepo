// The risk register (docs/risks/register.md): how it is read and the checks on its entries; the code
// markers that point at them and due reviews are in risk-markers.mjs. Used by docs-check.mjs (and its --base checks in
// since-base.mjs), pr-risk-line.mjs, risk-hook.mjs and the ticket jobs (tools/scripts/tickets). The format itself is
// written once, in the register file, below its table.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULE_ID, fenced, lf } from './text.mjs';

export const RISKS = 'docs/risks/register.md';
const FORMAT = `the format is under "Columns" in ${RISKS}`;

// Every field of a full entry, in the order a private ticket lists them; "Warning sign" may be left out.
export const FIELDS = [
  'What could happen',
  'Who it affects',
  'Category',
  'Severity',
  'Probability',
  'Score',
  'Treatment',
  'How addressed or why left',
  'Decided',
  'Review',
  'Links',
  'Status',
  'Raised',
  'Last reviewed',
  'Warning sign',
];
// A security entry is public, so it keeps only these; the private ticket holds the rest.
export const SECURITY_FIELDS = [
  'Category',
  'Review',
  'Links',
  'Status',
  'Raised',
  'Last reviewed',
];
// The one table's columns, in order: what a reader needs first stays in view before any scrolling.
export const COLUMNS = [
  'ID',
  'Risk',
  'Score',
  'Severity',
  'Probability',
  'What could happen',
  'Who it affects',
  'How addressed or why left',
  'Treatment',
  'Status',
  'Decided',
  'Category',
  'Review',
  'Last reviewed',
  'Raised',
  'Links',
  'Warning sign',
];
const OPTIONAL = new Set(['Warning sign']);
const CATEGORIES = [
  'security',
  'privacy',
  'data loss',
  'availability',
  'cost',
  'legal',
  'delivery',
];
const TREATMENTS = ['reduce', 'avoid', 'share', 'accept'];
const STATUSES = ['open', 'treating', 'accepted'];
const READINGS = ['per person', 'whole part broken', 'one-off event'];
// A date YYYY-MM-DD that exists in the calendar.
export const isDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
// "last added" makes two branches that take the same id change this line differently, so git
// refuses to merge the second one until it takes a new id.
const NEXT_LINE =
  /^Next id: (RISK-(\d{3})) \(last added: (RISK-(\d{3})) (\S.*)\)\s*$/;
const TICKET = /^project#(\d+)$/;
export const REVIEW_TICKET = /^when project#(\d+) is done$/;
const SECURITY_TITLE = /^Security risk, details in project#(\d+)$/;

export const band = (score) =>
  score >= 60
    ? 'critical'
    : score >= 30
      ? 'high'
      : score >= 15
        ? 'medium'
        : score >= 6
          ? 'low'
          : 'trivial';

// A table row's cells. "\\|" is a bar inside a cell; "&nbsp;" only makes a column wider.
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) =>
      c
        .replace(/&nbsp;/g, ' ')
        .replace(/\\\|/g, '|')
        .trim(),
    );
// A line that is meant as a risk's row, whether or not the table holds it.
const LIKE_ROW = /^[^|]*\|?[^|]*\bRISK-\d+[^|]*\|/i;
const ID_CELL = /^<a id="risk-(\d{3})"><\/a>RISK-(\d{3})$/;

// GitHub shows a table only with a full line of dashes under its names, and a row that sits outside
// the table would be read by nobody. The table is lines `head` to `end`, `end` not included.
function checkShape({ lines, code, head, end, bad }) {
  const dashes = cellsOf(lines[head + 1] ?? '');
  if (
    dashes.length !== COLUMNS.length ||
    !dashes.every((c) => /^:?-+:?$/.test(c)) ||
    lines[head + 1].includes('&nbsp;')
  )
    bad(
      head + 1,
      `the line under the column names must hold "---" ${COLUMNS.length} times, once for each column, or GitHub shows no table`,
    );
  lines.forEach((l, i) => {
    if (!code[i] && LIKE_ROW.test(l) && (i < head || i >= end))
      bad(
        i,
        'this risk is outside the table, so nothing reads it; put its row straight under the others, with no blank line between, starting with "|"',
      );
  });
}

/**
 * Reads the register's lines: its "Next id:" line and its one table, whose first column is "ID".
 * Each entry is { id, num, title, line, fields: Map(name -> { value, line }), text }; an empty cell
 * has no field. `problems` lists what is wrong with the table itself, as { line, message }.
 */
export function parseRisks(lines) {
  const code = fenced(lines);
  const nextLine = lines.slice(0, 10).findIndex((l) => NEXT_LINE.test(l));
  const m = lines[nextLine]?.match(NEXT_LINE);
  const next =
    nextLine < 0
      ? undefined
      : {
          id: m[1],
          num: Number(m[2]),
          last: { id: m[3], num: Number(m[4]), title: m[5] },
          line: nextLine + 1,
        };
  const entries = [];
  const problems = [];
  const bad = (i, message) => problems.push({ line: i + 1, message });
  const isRow = (i) => !code[i] && /^\s*\|/.test(lines[i] ?? '');
  const heads = lines.flatMap((l, i) =>
    isRow(i) && !isRow(i - 1) && cellsOf(l)[0] === 'ID' ? [i] : [],
  );
  lines.forEach((l, i) => {
    if (!code[i] && /^#+ RISK-/.test(l))
      bad(i, `a risk is a row of the one table, not a heading; ${FORMAT}`);
  });
  if (!heads.length)
    bad(0, `no table with the columns ${COLUMNS.join(', ')}; ${FORMAT}`);
  for (const i of heads.slice(1))
    bad(i, `a second table of risks; every risk is a row of the first one`);
  if (heads.length && cellsOf(lines[heads[0]]).join('|') !== COLUMNS.join('|'))
    bad(
      heads[0],
      `the table's columns must be ${COLUMNS.join(', ')}, in that order`,
    );
  else if (heads.length) {
    let end = heads[0] + 2;
    while (isRow(end)) end++;
    checkShape({ lines, code, head: heads[0], end, bad });
    for (let i = heads[0] + 2; i < end; i++) {
      const cells = cellsOf(lines[i]);
      const id = cells[0].match(ID_CELL);
      if (!id || id[1] !== id[2] || !cells[1]) {
        bad(
          i,
          `a risk's row starts with <a id="risk-<nnn>"></a>RISK-<NNN>, the same number twice, then its name; ${FORMAT}`,
        );
        continue;
      }
      if (cells.length !== COLUMNS.length) {
        bad(
          i,
          `RISK-${id[2]} has ${cells.length} cells and the table has ${COLUMNS.length} columns; leave a cell empty when it has no value, and write a bar inside a cell as \\|`,
        );
        continue;
      }
      entries.push({
        id: `RISK-${id[2]}`,
        num: Number(id[2]),
        title: cells[1],
        line: i + 1,
        fields: new Map(
          COLUMNS.slice(2).flatMap((name, k) =>
            cells[k + 2] ? [[name, { value: cells[k + 2], line: i + 1 }]] : [],
          ),
        ),
        text: lines[i].trim(),
      });
    }
  }
  return { next, entries, problems };
}

export const readRisks = (root) => {
  const path = join(root, RISKS);
  if (!existsSync(path)) return undefined;
  return parseRisks(lf(readFileSync(path, 'utf8')).split('\n'));
};

export const value = (entry, name) => entry.fields.get(name)?.value ?? '';
export const isSecurity = (entry) => value(entry, 'Category') === 'security';
export const links = (entry) =>
  value(entry, 'Links')
    .split(',')
    .map((s) => s.trim().replace(/^`|`$/g, ''))
    .filter(Boolean);
export const tickets = (entry) =>
  links(entry).flatMap((l) => l.match(TICKET)?.[1] ?? []);

// --- The checks on the current register ---------------------------------------------------------

// The shape of one Links item: a ticket, a rule id, a decision id, a risk id or a repository path.
const linkProblem = (item, { ruleIds, registerIds, riskIds, root }) => {
  if (TICKET.test(item)) return undefined;
  if (new RegExp(`^(?:${RULE_ID}|PRIN-\\d{2})$`).test(item))
    return ruleIds.has(item)
      ? undefined
      : `names ${item}, which no rule file has; fix the id`;
  if (/^RISK-\d{3}$/.test(item))
    return riskIds.has(item)
      ? undefined
      : `names ${item}, which has no entry; fix the id`;
  if (registerIds.has(item)) return undefined;
  if (existsSync(join(root, item))) return undefined;
  return `names "${item}", which is not a ticket (project#N), a rule id, a decision id in docs/decisions/register.md, a risk id or an existing repository path; fix it`;
};

// A row fills every cell its kind of entry needs. checkDecided says when Decided may be empty.
const checkCells = (entry, at, fail) => {
  const needed = isSecurity(entry) ? SECURITY_FIELDS : FIELDS;
  const missing = needed.filter(
    (n) => !OPTIONAL.has(n) && n !== 'Decided' && !entry.fields.has(n),
  );
  if (missing.length)
    fail(at(entry.line), `missing ${missing.join(', ')}; fill each cell`);
  for (const n of entry.fields.keys())
    if (!needed.includes(n))
      fail(
        at(entry.line),
        `"${n}" does not belong in a security entry; leave its cell empty and put it in the private ticket. A security entry holds only ${SECURITY_FIELDS.join(', ')}`,
      );
};

// Severity and probability are both 1 to 10.
const SCALE = /^(?:[1-9]|10)$/;
const checkScores = (entry, at, fail) => {
  const line = (n) => at(entry.fields.get(n)?.line ?? entry.line);
  const sev = value(entry, 'Severity');
  if (!SCALE.test(sev))
    fail(line('Severity'), `Severity "${sev}" must be a whole number 1 to 10`);
  const p = value(entry, 'Probability').match(
    /^([1-9]|10) \(([^:]+): (\S.*)\)$/,
  );
  if (!p || !READINGS.includes(p[2]))
    fail(
      line('Probability'),
      `Probability must be "<1-10> (<reading>: <words>)", the reading one of ${READINGS.join(', ')}; e.g. "5 (whole part broken: down about 0.1% to 0.3% of the time)"`,
    );
  const s = value(entry, 'Score').match(/^(\d+)\/100 \(([a-z]+)\)$/);
  if (!s) {
    fail(
      line('Score'),
      'Score must be "<severity × probability>/100 (<trivial | low | medium | high | critical>)"',
    );
    return;
  }
  if (!SCALE.test(sev) || !p) return;
  const product = Number(sev) * Number(p[1]);
  if (Number(s[1]) !== product)
    fail(
      line('Score'),
      `Score ${s[1]} is not Severity × Probability (${sev} × ${p[1]} = ${product}); write ${product}/100 (${band(product)})`,
    );
  else if (s[2] !== band(product))
    fail(
      line('Score'),
      `Score ${product} is in the band "${band(product)}", not "${s[2]}"; bands: 1–5 trivial, 6–14 low, 15–29 medium, 30–59 high, 60–100 critical`,
    );
};

// Decided is a decision id in the register, or the owner's words in quotes with the date.
const checkDecided = (entry, at, fail, registerIds) => {
  const decided = value(entry, 'Decided');
  const status = value(entry, 'Status');
  const where = at(entry.fields.get('Decided')?.line ?? entry.line);
  if (!decided) {
    if (value(entry, 'Treatment') === 'accept')
      fail(
        where,
        "Treatment accept needs Decided: the owner's exact words and the date, or a decision id from docs/decisions/register.md (PRIN-17)",
      );
    else if (status !== 'open')
      fail(
        where,
        `Decided is empty but Status is ${status}; give the owner's words and the date, or a decision id, or set Status to open`,
      );
    return;
  }
  if (registerIds.has(decided)) return;
  if (/^[A-Za-z0-9.-]+$/.test(decided))
    fail(
      where,
      `Decided names ${decided}, which has no row in docs/decisions/register.md; fix the id or add the row`,
    );
  else if (
    !/"[^"]+"|“[^”]+”/.test(decided) ||
    !decided.match(/\d{4,}-\d{2}-\d{2,}/g)?.every(isDate)
  )
    fail(
      where,
      "Decided must be a decision id from docs/decisions/register.md, or the owner's exact words in quotes with the date (a real date, YYYY-MM-DD)",
    );
};

const checkFullEntry = (entry, at, fail, ctx) => {
  const line = (n) => at(entry.fields.get(n)?.line ?? entry.line);
  for (const n of [
    'What could happen',
    'Who it affects',
    'How addressed or why left',
  ])
    if (entry.fields.has(n) && !value(entry, n))
      fail(line(n), `"${n}:" is empty; write it in plain words`);
  const what = value(entry, 'What could happen');
  if (what.split(/\s+/).length >= 30)
    fail(
      line('What could happen'),
      `"What could happen" is ${what.split(/\s+/).length} words, limit 29: one line, "because <cause>, <event>, leading to <effect>"`,
    );
  if (entry.fields.has('Warning sign') && !value(entry, 'Warning sign'))
    fail(
      line('Warning sign'),
      '"Warning sign:" is empty; name the alert or check, or remove the line',
    );
  checkScores(entry, at, fail);
  const treatment = value(entry, 'Treatment');
  if (!TREATMENTS.includes(treatment))
    fail(
      line('Treatment'),
      `Treatment "${treatment}" is not one of ${TREATMENTS.join(', ')}`,
    );
  const status = value(entry, 'Status');
  if (status === 'accepted' && treatment !== 'accept')
    fail(
      line('Status'),
      `Status accepted needs Treatment accept, not ${treatment}; fix one of them`,
    );
  if (status === 'treating' && treatment === 'accept')
    fail(
      line('Status'),
      'Status treating needs Treatment reduce, avoid or share; an accepted risk has Status accepted',
    );
  if (['reduce', 'avoid'].includes(treatment) && !tickets(entry).length)
    fail(
      line('Links'),
      `Treatment ${treatment} needs the ticket that does the work in Links, as project#<number>`,
    );
  checkDecided(entry, at, fail, ctx.registerIds);
};

const checkCommon = (entry, at, fail, ctx) => {
  const line = (n) => at(entry.fields.get(n)?.line ?? entry.line);
  const category = value(entry, 'Category');
  if (!CATEGORIES.includes(category))
    fail(
      line('Category'),
      `Category "${category}" is not one of ${CATEGORIES.join(', ')}`,
    );
  const status = value(entry, 'Status');
  if (!STATUSES.includes(status))
    fail(
      line('Status'),
      `Status "${status}" is not one of ${STATUSES.join(', ')}`,
    );
  const review = value(entry, 'Review');
  if (review !== 'indefinite' && !isDate(review) && !REVIEW_TICKET.test(review))
    fail(
      line('Review'),
      `Review "${review}" must be "indefinite", a real date YYYY-MM-DD, or "when project#<number> is done"`,
    );
  const raised = value(entry, 'Raised');
  const reviewed = value(entry, 'Last reviewed');
  for (const [n, v] of [
    ['Raised', raised],
    ['Last reviewed', reviewed],
  ])
    if (!isDate(v)) fail(line(n), `${n} "${v}" must be a real date YYYY-MM-DD`);
  if (isDate(raised) && isDate(reviewed) && reviewed < raised)
    fail(
      line('Last reviewed'),
      `Last reviewed ${reviewed} is before Raised ${raised}; fix the dates`,
    );
  for (const item of ctx.skipLinks ? [] : links(entry)) {
    const problem = linkProblem(item, ctx);
    if (problem) fail(line('Links'), `Links ${problem}`);
  }
};

const checkSecurityEntry = (entry, at, fail) => {
  const t = entry.title.match(SECURITY_TITLE);
  if (!t)
    fail(
      at(entry.line),
      'a security entry\'s title is "Security risk, details in project#<number>", so the public file says nothing about the hole',
    );
  else if (!tickets(entry).includes(t[1]))
    fail(
      at(entry.line),
      `a security entry's Links include its ticket, project#${t[1]}`,
    );
};

// --- A security entry's private ticket ------------------------------------------------------------

// The fields a security entry leaves out of the public file; its private ticket holds them.
export const PRIVATE_FIELDS = FIELDS.filter(
  (n) => !SECURITY_FIELDS.includes(n),
);
const PRIVATE_LINE = new RegExp(
  `^\\s*- (${PRIVATE_FIELDS.join('|')}):(?: (.*))?$`,
);

/**
 * Checks the private ticket of a security entry: its text holds each field the public entry leaves
 * out, as "- <Field>: <value>" lines in the order of a full entry, and those fields pass the checks a
 * full entry passes, read together with the public entry's Status and Links. Other lines in the
 * ticket are left alone. `fail(message)` for each problem; ctx: { registerIds }. Returns the entry with
 * the ticket's fields filled in.
 */
export function checkTicketFields(entry, body, fail, ctx) {
  const ticket = { ...entry, fields: new Map() };
  String(body ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .forEach((l, i) => {
      const f = l.match(PRIVATE_LINE);
      if (!f) return;
      if (ticket.fields.has(f[1]))
        return fail(`"${f[1]}:" is in the ticket twice; keep one`);
      ticket.fields.set(f[1], { value: (f[2] ?? '').trim(), line: i + 1 });
    });
  const at = () => 'ticket';
  const f = (_where, message) => fail(message);
  const missing = PRIVATE_FIELDS.filter(
    (n) => !OPTIONAL.has(n) && !ticket.fields.has(n),
  );
  if (missing.length)
    fail(
      `missing ${missing.map((n) => `"${n}:"`).join(', ')}; add each line, in the order ${PRIVATE_FIELDS.join(', ')}`,
    );
  const order = [...ticket.fields.keys()];
  if (order.join() !== PRIVATE_FIELDS.filter((n) => order.includes(n)).join())
    fail(
      `fields out of order; put them in the order ${PRIVATE_FIELDS.join(', ')}`,
    );
  const merged = {
    ...entry,
    fields: new Map([...entry.fields, ...ticket.fields]),
  };
  checkFullEntry(merged, at, f, ctx);
  return merged;
}

// --- The order of the entries --------------------------------------------------------------------

// Scored entries go highest Score first, equal scores in id order. Security entries have no public
// score, so they go last in id order, where their place says nothing about the private score.
export const scoreOf = (e) => Number(value(e, 'Score').match(/^\d+/)?.[0] ?? 0);
const sortKey = (a, b) =>
  isSecurity(a) - isSecurity(b) ||
  (isSecurity(a) ? 0 : scoreOf(b) - scoreOf(a)) ||
  a.num - b.num;
const place = (e) => (isSecurity(e) ? e.id : `${e.id} (score ${scoreOf(e)})`);

function checkSorted(register, at, fail) {
  const expected = [...register.entries].sort(sortKey);
  const i = register.entries.findIndex((e, k) => e !== expected[k]);
  if (i < 0) return;
  const e = expected[i];
  fail(
    at(e.line),
    `${place(e)} is out of place; move it to just before ${place(register.entries[i])}. Rows go highest Score first and equal scores in id order, then security entries in id order`,
  );
}

// "last added" is the id just below Next id, with that entry's title while the entry exists.
function checkLastAdded({ next, entries }, at, fail) {
  if (!next) return;
  const { last } = next;
  if (last.num !== next.num - 1)
    fail(
      at(next.line),
      `"last added: ${last.id}" must be the id just below "Next id: ${next.id}"; take ids one at a time`,
    );
  const entry = entries.find((e) => e.id === last.id);
  if (entry && entry.title !== last.title)
    fail(
      at(next.line),
      `"last added" gives ${last.id} another name than its row; write "last added: ${last.id} ${entry.title}"`,
    );
}

/**
 * Checks the register file: its ids, each entry's fields and the order of the entries. `fail(where, message)`.
 * ruleIds: Map or Set of rule and principle ids; registerIds: Map of decision ids. skipLinks leaves out
 * what each Links item names, for a checkout without the code (the ticket jobs).
 */
export function checkRisks({ root, fail, ruleIds, registerIds, skipLinks }) {
  const register = readRisks(root);
  if (!register) return undefined;
  const at = (n) => `${RISKS}:${n}`;
  if (!register.next)
    fail(
      RISKS,
      'no "Next id: RISK-<NNN> (last added: RISK-<NNN> <title>)" line in the first 10 lines; add one above the table',
    );
  for (const p of register.problems) fail(at(p.line), p.message);
  const seen = new Map();
  for (const e of register.entries) {
    if (seen.has(e.id))
      fail(
        at(e.line),
        `duplicate id ${e.id} (also at line ${seen.get(e.id)}); take the "Next id:" and raise it by one`,
      );
    else seen.set(e.id, e.line);
    if (register.next && e.num >= register.next.num)
      fail(
        at(e.line),
        `${e.id} is at or above "Next id: ${register.next.id}"; raise Next id above ${e.id}`,
      );
  }
  checkLastAdded(register, at, fail);
  const ctx = { ruleIds, registerIds, riskIds: seen, root, skipLinks };
  for (const e of register.entries) {
    const where = (n) => `${at(n)}: ${e.id}`;
    const f = (w, msg) => fail(w, msg);
    checkCells(e, where, f);
    checkCommon(e, where, f, ctx);
    if (isSecurity(e)) checkSecurityEntry(e, where, f);
    else checkFullEntry(e, where, f, ctx);
  }
  checkSorted(register, at, fail);
  return register;
}
