#!/usr/bin/env node
// Runs every chart's query once against Axiom and says what a person would see: a chart that
// fails, is empty, shows one point, is all zero, has an always-empty column or has too many rows.
// A definition can pass check.mjs and still draw nothing; this is the only check that sees the data.
//
//   node .agents/skills/building-dashboards/scripts/run-queries.mjs [folder] [--only <text>] [--window -7d]
//
// Needs the `axiom` CLI signed in (docs/tooling-and-accounts.md, "Axiom"). Read only. Each run spends
// query time from the plan's monthly allowance, so run it when a dashboard changes, not in CI.
// Exit 1 when any chart fails or is empty.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { LIMITS } from './check.mjs';
import { readDashboards } from './read-tf.mjs';

const LINES = 8; // more lines than this on one time chart cannot be told apart
const SLICES = 3;

const isNumber = (v) => typeof v === 'number';

/** What a person would see for this chart, given the rows its query returned. */
export function judge(chart, rows) {
  if (rows.length === 0)
    return [{ level: 'error', message: 'returns no rows: the chart is empty' }];
  const out = [];
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const values = columns.filter(
    (c) => c !== '_time' && rows.some((r) => isNumber(r[c])),
  );
  const labels = columns.filter((c) => c !== '_time' && !values.includes(c));

  for (const c of columns)
    if (rows.every((r) => r[c] === null || r[c] === undefined || r[c] === ''))
      out.push({
        level: 'error',
        message: `column "${c}" is empty in every row`,
      });
  for (const c of values)
    if (rows.every((r) => !r[c]))
      out.push({
        level: 'warning',
        message: `"${c}" is 0 in every row: fine for a count of failures, a dead chart otherwise`,
      });

  const overTime = columns.includes('_time');
  if (overTime && (chart.type === 'TimeSeries' || chart.type === 'Statistic')) {
    const points = new Set(
      rows.filter((r) => values.some((c) => r[c])).map((r) => r._time),
    ).size;
    if (points === 1)
      out.push({
        level: 'warning',
        message: 'one point in time: no trend to read',
      });
    const lines = new Set(rows.map((r) => labels.map((l) => r[l]).join('|')))
      .size;
    if (lines > LINES)
      out.push({
        level: 'warning',
        message: `${lines} lines; group into at most ${LINES}`,
      });
  } else if (chart.type === 'Pie') {
    if (rows.length > SLICES)
      out.push({
        level: 'warning',
        message: `${rows.length} slices; at most ${SLICES} can be read`,
      });
    if (rows.length === 1)
      out.push({ level: 'warning', message: 'one slice: nothing to compare' });
  } else if (
    !overTime &&
    rows.length === 1 &&
    chart.type !== 'Statistic' &&
    chart.type !== 'Table'
  )
    out.push({ level: 'warning', message: 'one value: nothing to compare' });
  if (chart.type === 'Table' && rows.length > LIMITS.tableRows)
    out.push({
      level: 'warning',
      message: `${rows.length} rows; show at most ${LIMITS.tableRows}`,
    });
  return out;
}

// "qr-now-7d" (a dashboard's window) → "-7d" (the CLI's).
export const cliWindow = (w) =>
  /^qr-now(-\d+[smhdw])$/.exec(w ?? '')?.[1] ?? '-24h';

function runQuery(apl, start) {
  const r = spawnSync(
    'axiom',
    ['query', apl, '--start-time', start, '-f', 'json'],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (r.error) return { error: `cannot run the axiom CLI (${r.error.code})` };
  if (r.status !== 0)
    return {
      error: (r.stderr || r.stdout).trim().split('\n')[0].slice(0, 200),
    };
  const rows = [];
  for (const line of r.stdout.split('\n'))
    if (line.trim().startsWith('{')) rows.push(JSON.parse(line));
  return { rows };
}

function main(argv) {
  const flag = (name) =>
    argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
  const dir = argv.find(
    (a, i) =>
      !a.startsWith('-') && !['--only', '--window'].includes(argv[i - 1]),
  );
  const { dashboards, problems } = readDashboards(
    dir ?? 'infra/terraform/live/dev/axiom',
  );
  for (const p of problems) console.log(`error   ${p}`);
  let errors = problems.length;
  let warnings = 0;
  let ran = 0;
  for (const d of dashboards) {
    if (flag('--only') && !`${d.key} ${d.name}`.includes(flag('--only')))
      continue;
    const start = flag('--window') ?? cliWindow(d.window);
    console.log(`\n${d.name} (window ${start})`);
    for (const c of d.charts.filter((x) => x.query)) {
      ran++;
      const { rows, error } = runQuery(c.query, start);
      const found = error
        ? [{ level: 'error', message: `query fails: ${error}` }]
        : judge(c, rows);
      if (!found.length)
        console.log(`  ok      ${c.id}: ${rows.length} row(s)`);
      for (const f of found) {
        console.log(`  ${f.level.padEnd(7)} ${c.id}: ${f.message}`);
        if (f.level === 'error') errors++;
        else warnings++;
      }
    }
  }
  console.log(
    `\ndashboards:run: ${ran} queries run, ${errors} error(s), ${warnings} warning(s)`,
  );
  process.exit(errors ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
