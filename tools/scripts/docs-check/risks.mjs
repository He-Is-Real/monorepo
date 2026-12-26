// The risk register (docs/risks/register.md): how it is read and the checks on its entries; the code
// markers that point at them and due reviews are in risk-markers.mjs. Used by docs-check.mjs (and its --base checks in
// since-base.mjs), pr-risk-line.mjs, risk-hook.mjs and the ticket jobs (tools/scripts/tickets). The format itself is
// written once, at the top of the register file.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULE_ID, fenced, lf } from './text.mjs';

export const RISKS = 'docs/risks/register.md';
const FORMAT = `the format is at the top of ${RISKS}`;

// Every field of a full entry, in order; "Warning sign" may be left out.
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
  score >= 20
    ? 'critical'
    : score >= 10
      ? 'high'
      : score >= 5
        ? 'medium'
        : 'low';

/**
 * Reads the register's lines: its "Next id:" line and its entries. Each entry is
 * { id, num, title, line, fields: Map(name -> { value, line }), order: [names], text, stray: [line numbers] }.
 * `badHeadings` lists "###" headings that are not "### RISK-NNN <title>".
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
  const badHeadings = [];
  const sections = []; // { name, line } for each "## " heading
  let entry;
  const close = (end) => {
    if (!entry) return;
    entry.text = lines
      .slice(entry.line - 1, end)
      .join('\n')
      .trimEnd();
    entries.push(entry);
    entry = undefined;
  };
  lines.forEach((l, i) => {
    if (code[i]) return;
    if (l.startsWith('#')) {
      close(i);
      if (l.startsWith('## '))
        sections.push({ name: l.slice(3).trim(), line: i + 1 });
      if (!l.startsWith('### ')) return;
      const h = l.match(/^### (RISK-(\d{3})) (\S.*)$/);
      if (!h) return badHeadings.push(i + 1);
      entry = {
        id: h[1],
        num: Number(h[2]),
        title: h[3].trim(),
        line: i + 1,
        section: sections.at(-1)?.name,
        fields: new Map(),
        order: [],
        stray: [],
      };
      return;
    }
    if (!entry || !l.trim()) return;
    const f = l.match(/^- ([A-Z][a-z]+(?: [a-z-]+)*):(?: (.*))?$/);
    if (!f || entry.fields.has(f[1])) return entry.stray.push(i + 1);
    entry.fields.set(f[1], { value: (f[2] ?? '').trim(), line: i + 1 });
    entry.order.push(f[1]);
  });
  close(lines.length);
  return { next, entries, badHeadings, sections };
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

const checkOrder = (
  entry,
  at,
  fail,
  expected = isSecurity(entry) ? SECURITY_FIELDS : FIELDS,
) => {
  const unknown = entry.order.filter((n) => !expected.includes(n));
  for (const n of unknown)
    fail(
      at(entry.fields.get(n).line),
      isSecurity(entry)
        ? `"${n}:" does not belong in a security entry; it goes in the private ticket. A security entry holds only ${SECURITY_FIELDS.join(', ')}`
        : `unknown field "${n}:"; the fields are ${FIELDS.join(', ')}`,
    );
  const missing = expected.filter(
    (n) => !OPTIONAL.has(n) && !entry.fields.has(n),
  );
  if (missing.length)
    fail(
      at(entry.line),
      `missing ${missing.map((n) => `"${n}:"`).join(', ')}; add each line, in the order ${expected.join(', ')}`,
    );
  const known = entry.order.filter((n) => expected.includes(n));
  const sorted = [...known].sort(
    (a, b) => expected.indexOf(a) - expected.indexOf(b),
  );
  if (known.join() !== sorted.join())
    fail(
      at(entry.line),
      `fields out of order; put them in the order ${expected.join(', ')}`,
    );
  for (const n of entry.stray)
    fail(
      at(n),
      'an entry holds only "- <Field>: <value>" lines, each field once; fix or remove this line',
    );
};

const checkScores = (entry, at, fail) => {
  const line = (n) => at(entry.fields.get(n)?.line ?? entry.line);
  const sev = value(entry, 'Severity');
  if (!/^[1-5]$/.test(sev))
    fail(line('Severity'), `Severity "${sev}" must be a whole number 1 to 5`);
  const p = value(entry, 'Probability').match(/^([1-5]) \(([^:]+): (\S.*)\)$/);
  if (!p || !READINGS.includes(p[2]))
    fail(
      line('Probability'),
      `Probability must be "<1-5> (<reading>: <words>)", the reading one of ${READINGS.join(', ')}; e.g. "3 (whole part broken: down about 0.1% to 1% of the time)"`,
    );
  const s = value(entry, 'Score').match(/^(\d+) \(([a-z]+)\)$/);
  if (!s) {
    fail(
      line('Score'),
      'Score must be "<severity × probability> (<low | medium | high | critical>)"',
    );
    return;
  }
  if (!/^[1-5]$/.test(sev) || !p) return;
  const product = Number(sev) * Number(p[1]);
  if (Number(s[1]) !== product)
    fail(
      line('Score'),
      `Score ${s[1]} is not Severity × Probability (${sev} × ${p[1]} = ${product}); write ${product} (${band(product)})`,
    );
  else if (s[2] !== band(product))
    fail(
      line('Score'),
      `Score ${product} is in the band "${band(product)}", not "${s[2]}"; bands: 1–4 low, 5–9 medium, 10–16 high, 20–25 critical`,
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
    !/\d{4}-\d{2}-\d{2}/.test(decided)
  )
    fail(
      where,
      "Decided must be a decision id from docs/decisions/register.md, or the owner's exact words in quotes with the date (YYYY-MM-DD)",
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
 * ticket are left alone. `fail(message)` for each problem; ctx: { registerIds }.
 */
export function checkTicketFields(entry, body, fail, ctx) {
  const ticket = { ...entry, fields: new Map(), order: [], stray: [] };
  String(body ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .forEach((l, i) => {
      const f = l.match(PRIVATE_LINE);
      if (!f) return;
      if (ticket.fields.has(f[1]))
        return fail(`"${f[1]}:" is in the ticket twice; keep one`);
      ticket.fields.set(f[1], { value: (f[2] ?? '').trim(), line: i + 1 });
      ticket.order.push(f[1]);
    });
  const at = () => 'ticket';
  const f = (_where, message) => fail(message);
  checkOrder(ticket, at, f, PRIVATE_FIELDS);
  const merged = {
    ...entry,
    fields: new Map([...entry.fields, ...ticket.fields]),
  };
  checkFullEntry(merged, at, f, ctx);
}

// --- The order of the entries --------------------------------------------------------------------

// Two sections, in this order. Scored entries go highest Score first, equal scores in id order.
// Security entries have no public score, so they sit apart in id order, where their place says
// nothing about the private score.
export const SECTIONS = ['Risks', 'Security risks'];
export const sectionOf = (e) => (isSecurity(e) ? 'Security risks' : 'Risks');
const scoreOf = (e) => Number(value(e, 'Score').match(/^\d+/)?.[0] ?? 0);
const sortKey = (a, b) =>
  SECTIONS.indexOf(sectionOf(a)) - SECTIONS.indexOf(sectionOf(b)) ||
  (sectionOf(a) === 'Risks' ? scoreOf(b) - scoreOf(a) : 0) ||
  a.num - b.num;
const place = (e) =>
  sectionOf(e) === 'Risks' ? `${e.id} (score ${scoreOf(e)})` : e.id;

function checkSorted(register, at, fail) {
  const heads = register.sections.filter((s) => SECTIONS.includes(s.name));
  heads.forEach((s, k) => {
    if (k && SECTIONS.indexOf(s.name) <= SECTIONS.indexOf(heads[k - 1].name))
      fail(
        at(s.line),
        `"## ${s.name}" is out of order; the sections are "## ${SECTIONS.join('", then "## ')}", each at most once`,
      );
  });
  for (const e of register.entries)
    if (e.section !== sectionOf(e))
      fail(
        at(e.line),
        `${e.id} is under "## ${e.section ?? '(no section)'}"; it belongs under "## ${sectionOf(e)}" (${FORMAT})`,
      );
  const expected = [...register.entries].sort(sortKey);
  const i = register.entries.findIndex((e, k) => e !== expected[k]);
  if (i < 0) return;
  const e = expected[i];
  fail(
    at(e.line),
    `${place(e)} is out of place; move it to just before ${place(register.entries[i])}. Entries go highest Score first and equal scores in id order; security entries go in id order in their own section`,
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
      `"last added" gives ${last.id} another title than its heading; write "last added: ${last.id} ${entry.title}"`,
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
      'no "Next id: RISK-<NNN> (last added: RISK-<NNN> <title>)" line in the first 10 lines; add one above the first entry',
    );
  for (const n of register.badHeadings)
    fail(
      at(n),
      `a "###" heading is a risk: "### RISK-<NNN> <title>"; ${FORMAT}`,
    );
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
    checkOrder(e, where, f);
    checkCommon(e, where, f, ctx);
    if (isSecurity(e)) checkSecurityEntry(e, where, f);
    else checkFullEntry(e, where, f, ctx);
  }
  checkSorted(register, at, fail);
  return register;
}
