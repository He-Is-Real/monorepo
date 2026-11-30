#!/usr/bin/env node
// Checks dashboard definitions against the rules of the building-dashboards skill (SKILL.md beside
// this folder names each rule). Reads our OpenTofu dashboards by default, or any dashboard written
// as the plain model (`--model file.json`, the shape read-tf.mjs returns), so a dashboard built in
// another tool is held to the same rules.
//
//   node .agents/skills/building-dashboards/scripts/check.mjs [folder] [--model file.json] [--strict]
//
// Exit 1 on any error; `--strict` also fails on warnings.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readDashboards } from './read-tf.mjs';

export const LIMITS = { charts: 9, notes: 2, tableRows: 25, titleChars: 60 };

// Fields that say which person. Counting them is fine; listing or grouping by them is allowed in
// one table only (the logging decision on the site-use dashboard, LG-14d).
const PERSON = ['user.id', 'user.email', 'user.id_hash', 'user.email_hash'];
export const ACCOUNTS_TABLE = 'most-active-accounts';
// Fields no chart may read: one story, one address (IP or full page address), one visit or token.
const NEVER = [
  'client.ip',
  'client.ip_hash',
  'story.id',
  'story.slug',
  'story.title',
  'http.path',
  'url.path',
  'url.full',
  'user.session_hash',
  'user.token_hash',
];

const mentions = (query, field) =>
  new RegExp(`(?<![\\w.])${field.replace(/\./g, '\\.')}(?!\\w)`).test(query);

// `dcount(['user.id'])` and `isnotempty(['user.id'])` count people without showing one.
const withoutCounting = (query) =>
  query.replace(
    /\b(dcount|dcountif|isnotempty|isempty)\(\s*(tostring\()?\[?['"]user\.id['"]\]?\)?/g,
    '$1(',
  );

// The parts of a `summarize` before `by`, split at top-level commas.
function aggregations(query) {
  const out = [];
  for (const m of query.matchAll(
    /\|\s*summarize\s+([\s\S]*?)(?=\n?\s*\||$)/g,
  )) {
    let depth = 0;
    let part = '';
    const body = m[1].split(/\sby\s(?![^()]*\))/)[0];
    for (const ch of body) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        out.push(part.trim());
        part = '';
      } else part += ch;
    }
    if (part.trim()) out.push(part.trim());
  }
  return out;
}

function layoutProblems(d, add) {
  const placed = d.charts.filter((c) =>
    ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(c.layout?.[k])),
  );
  for (const c of d.charts)
    if (!placed.includes(c))
      add('error', c, 'has no place in the layout (x, y, w, h)');
  // Half rows are allowed, so count in half-row cells.
  const cells = new Map();
  let bottom = 0;
  for (const c of placed) {
    const { x, y, w, h } = c.layout;
    if (x < 0 || y < 0 || w < 1 || h <= 0 || x + w > d.grid)
      add('error', c, `is outside the ${d.grid}-column grid (x ${x}, w ${w})`);
    for (let r = Math.round(y * 2); r < Math.round((y + h) * 2); r++)
      for (let col = x; col < Math.min(x + w, d.grid); col++) {
        const key = `${r}:${col}`;
        if (cells.has(key) && cells.get(key) !== c.id)
          add(
            'error',
            c,
            `overlaps "${cells.get(key)}"`,
            `overlap:${cells.get(key)}`,
          );
        cells.set(key, c.id);
      }
    bottom = Math.max(bottom, Math.round((y + h) * 2));
  }
  for (let r = 0; r < bottom; r++) {
    const filled = [...Array(d.grid).keys()].filter((col) =>
      cells.has(`${r}:${col}`),
    ).length;
    if (filled < d.grid) {
      add(
        'warning',
        null,
        `row ${r / 2} of the layout has ${d.grid - filled} empty column(s)`,
      );
      break;
    }
  }
  const rank = { Statistic: 0, Table: 2, LogStream: 2 };
  const firstTable = Math.min(
    ...placed.filter((c) => rank[c.type] === 2).map((c) => c.layout.y),
  );
  for (const c of placed)
    if (c.type === 'Statistic' && c.layout.y > firstTable)
      add(
        'warning',
        c,
        'is a headline number below a table; put headline numbers first',
      );
}

/** Returns `[{ level, dashboard, chart, where, message }]` for a list of dashboards. */
export function check(dashboards) {
  const found = [];
  const accountTables = [];
  for (const d of dashboards) {
    const seen = new Set();
    const add = (level, c, message, once = message) => {
      const key = `${c?.id}|${once}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push({
        level,
        dashboard: d.name,
        chart: c?.id,
        where: c?.where ?? d.source,
        message,
      });
    };
    const charts = d.charts.filter(
      (c) => c.type !== 'Note' && c.type !== 'Spacer',
    );
    const notes = d.charts.filter((c) => c.type === 'Note');

    if (!d.question || !d.question.includes('?'))
      add(
        'error',
        null,
        'the dashboard states no question it answers (its description needs one)',
      );
    if (!d.window)
      add('error', null, 'the dashboard has no default time window');
    if (d.refreshSeconds)
      add('error', null, 'auto-refresh is on; every refresh spends query time');
    if (charts.length > LIMITS.charts)
      add(
        'error',
        null,
        `${charts.length} charts; the limit is ${LIMITS.charts}. Split by question or cut`,
      );
    if (notes.length > LIMITS.notes)
      add(
        'warning',
        null,
        `${notes.length} notes; a dashboard that needs more is unclear`,
      );

    const ids = new Set();
    const titles = new Set();
    const questions = new Set();
    for (const c of d.charts) {
      if (!c.id || ids.has(c.id))
        add('error', c, 'needs an id no other chart here has');
      ids.add(c.id);
    }
    for (const c of charts) {
      const q = c.query ?? '';
      if (!c.query) add('error', c, 'has no query');
      if (q.includes('${'))
        add(
          'error',
          c,
          'has a query the checker cannot fully read (a ${…} is unresolved)',
        );
      if (!c.title) add('error', c, 'has no title');
      else {
        if (titles.has(c.title))
          add('error', c, `shares its title "${c.title}"`);
        if (c.title.length > LIMITS.titleChars)
          add(
            'warning',
            c,
            `title is ${c.title.length} characters; keep it under ${LIMITS.titleChars}`,
          );
        titles.add(c.title);
      }
      if (
        typeof c.question !== 'string' ||
        !c.question.trim().endsWith('?') ||
        c.question.length < 15
      )
        add(
          'error',
          c,
          'states no question it answers (`question`, a full sentence ending in "?")',
        );
      else if (questions.has(c.question))
        add('error', c, 'answers the same question as another chart');
      questions.add(c.question);

      if (c.type === 'Table') {
        const unnamed = aggregations(q).filter(
          (a) => !/^[\w.[\]']+\s*=/.test(a),
        );
        if (unnamed.length)
          add(
            'error',
            c,
            `has unnamed column(s): ${unnamed[0]}. Name each with its unit (p95_ms = …)`,
          );
        if (/\bsummarize\b/.test(q) && !/\|\s*(top|take|limit)\s+\d+/.test(q))
          add(
            'warning',
            c,
            `has no row limit; end with "top N by …" (at most ${LIMITS.tableRows})`,
          );
      } else if (!c.unit)
        add(
          'error',
          c,
          'names no unit (`unit`, such as "ms", "%", "requests")',
        );
      else if (
        !c.options?.customUnits &&
        !(c.title ?? '').toLowerCase().includes(String(c.unit).toLowerCase())
      )
        add(
          'error',
          c,
          `does not show its unit "${c.unit}" in the title or beside the number`,
        );

      if (c.type === 'Pie' || c.type === 'Gauge')
        add(
          'warning',
          c,
          `is a ${c.type}; a bar, a table or a number reads faster`,
        );
      if (c.type === 'Statistic' && !c.options?.showChart && !d.comparesWith)
        add(
          'warning',
          c,
          'is a bare number; add its trend line or a comparison with the period before',
        );
      if (
        c.options?.colorScheme &&
        c.type === 'Statistic' &&
        !c.options?.errorThreshold &&
        !c.options?.warningThreshold
      )
        add(
          'warning',
          c,
          `is coloured ${c.options.colorScheme} with no threshold; colour must mean a state`,
        );
      if (/column_ifexists\(/.test(q))
        add(
          'warning',
          c,
          'reads a field through column_ifexists(); chart only fields that arrive',
        );

      for (const f of NEVER)
        if (mentions(q, f))
          add(
            'error',
            c,
            `reads ${f}; no chart may show one story, address, visit or token`,
          );
      const isAccounts = c.id === ACCOUNTS_TABLE;
      if (isAccounts) {
        accountTables.push(`${d.name}/${c.id}`);
        if (c.type !== 'Table') add('error', c, 'must be a table');
        if (!/\|\s*top\s+\d+/.test(q))
          add('error', c, 'must end with "top N by …"');
      } else
        for (const f of PERSON)
          if (mentions(withoutCounting(q), f))
            add(
              'error',
              c,
              `reads ${f}; only the "${ACCOUNTS_TABLE}" table may name accounts. Count people with dcount() instead`,
            );
    }
    layoutProblems(d, add);
  }
  if (accountTables.length > 1)
    found.push({
      level: 'error',
      dashboard: '(all)',
      where: '',
      message: `${accountTables.length} tables name accounts (${accountTables.join(', ')}); one is allowed`,
    });
  return found;
}

function main(argv) {
  const strict = argv.includes('--strict');
  const m = argv.indexOf('--model');
  const dir = argv.find(
    (a, i) => !a.startsWith('--') && argv[i - 1] !== '--model',
  );
  let dashboards;
  let problems = [];
  if (m !== -1)
    dashboards = JSON.parse(readFileSync(argv[m + 1], 'utf8')).dashboards;
  else
    ({ dashboards, problems } = readDashboards(
      dir ?? 'infra/terraform/live/dev/axiom',
    ));
  const found = [
    ...problems.map((message) => ({
      level: 'error',
      dashboard: '(files)',
      where: '',
      message,
    })),
    ...check(dashboards),
  ];
  for (const f of found)
    console.log(
      `${f.level.padEnd(7)} ${f.where} ${f.dashboard}${f.chart ? ` / ${f.chart}` : ''}: ${f.message}`,
    );
  const errors = found.filter((f) => f.level === 'error').length;
  const warnings = found.length - errors;
  console.log(
    `dashboards:check: ${dashboards.length} dashboard(s), ${errors} error(s), ${warnings} warning(s)`,
  );
  process.exit(errors || (strict && warnings) ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
