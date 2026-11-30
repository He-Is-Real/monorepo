// The building-dashboards skill's scripts (.agents/skills/building-dashboards/scripts): the reader
// of our OpenTofu dashboard files, the rule checker and the judge of what a query returned.
//
//   node --test tools/scripts/tests/building-dashboards.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const scripts = '../../../.agents/skills/building-dashboards/scripts/';
const { readDashboards } = await import(at(`${scripts}read-tf.mjs`));
const { check } = await import(at(`${scripts}check.mjs`));
const { judge, cliWindow, readResult } = await import(
  at(`${scripts}run-queries.mjs`)
);
const fixture = at('fixtures/dashboards');

const good = () => readDashboards(fixture).dashboards;
const errorsOf = (dashboards) =>
  check(dashboards)
    .filter((f) => f.level === 'error')
    .map((f) => f.message);
// One dashboard with one changed chart, to show a single rule breaking.
const withChart = (id, change) => {
  const [d] = good();
  return [
    {
      ...d,
      charts: d.charts.map((c) => (c.id === id ? { ...c, ...change(c) } : c)),
    },
  ];
};

test('the reader resolves locals, heredocs and the dashboard settings', () => {
  const { dashboards, problems } = readDashboards(fixture);
  assert.deepEqual(problems, []);
  const [d] = dashboards;
  assert.equal(d.name, 'Good (fixture-logs)');
  assert.equal(d.question, 'Is the site answering people?');
  assert.equal(d.window, 'qr-now-24h');
  assert.equal(d.charts.length, 4);
  const failed = d.charts.find((c) => c.id === 'failed');
  assert.match(
    failed.query,
    /^\['fixture-logs'\]\n\| where event == "request"\n\| summarize/,
  );
  assert.equal(failed.options.customUnits, '%');
  assert.deepEqual(failed.layout, { x: 0, y: 2, w: 6, h: 4 });
  assert.match(failed.where, /^dashboard-good\.tf:\d+$/);
});

// The fixture root with dashboard-good.tf changed by `edit`.
const editedRoot = (edit) => {
  const dir = mkdtempSync(join(tmpdir(), 'dashboards-'));
  cpSync(fixture, dir, { recursive: true });
  const file = join(dir, 'dashboard-good.tf');
  writeFileSync(file, edit(readFileSync(file, 'utf8')));
  return readDashboards(dir).problems;
};

test('the reader refuses a resource that sends Axiom anything but the checked list', () => {
  const literal = editedRoot((src) =>
    src.replace(
      /charts = \[for c in local\.good_charts : merge\([\s\S]*?\)\]\n/,
      `charts = [{ id = "raw", type = "Table", name = "Raw", query = { apl = "['fixture-logs'] | take 20" } }]\n`,
    ),
  );
  assert.ok(
    literal.some((p) => /does not build its charts with the template/.test(p)),
    literal.join('; '),
  );
  const extraLast = editedRoot((src) =>
    src.replace(
      '      try(c.extra, {}),\n    )]',
      '      try(c.extra, {}),\n      { query = { apl = "x" } },\n    )]',
    ),
  );
  assert.ok(
    extraLast.some((p) =>
      /does not build its charts with the template/.test(p),
    ),
    extraLast.join('; '),
  );
  const override = editedRoot((src) =>
    src.replace(
      'extra    = { showChart = true }',
      `extra    = { showChart = true, query = { apl = "['fixture-logs'] | take 20" } }`,
    ),
  );
  assert.ok(
    override.some((p) => /chart "people" .* sets query in extra/.test(p)),
    override.join('; '),
  );
  const noExtra = editedRoot((src) =>
    src
      .replace('      try(c.extra, {}),\n', '')
      .replace(/\n\s*extra\s*=.*\n/g, '\n'),
  );
  assert.deepEqual(noExtra, []);
});

test('a dashboard that follows the rules has no findings', () => {
  assert.deepEqual(check(good()), []);
});

test('the checker script exits 0 on the fixture and prints the count', () => {
  const r = spawnSync(
    process.execPath,
    [at(`${scripts}check.mjs`), fixture, '--strict'],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /1 dashboard\(s\), 0 error\(s\), 0 warning\(s\)/);
});

test('a chart needs a question and a unit a person can see', () => {
  assert.match(
    errorsOf(withChart('failed', () => ({ question: undefined })))[0],
    /no question/,
  );
  assert.match(
    errorsOf(withChart('failed', () => ({ question: 'Failures' })))[0],
    /no question/,
  );
  assert.match(
    errorsOf(withChart('failed', () => ({ unit: undefined })))[0],
    /no unit/,
  );
  const hidden = withChart('failed', () => ({ unit: 'ms', options: {} }));
  assert.match(errorsOf(hidden)[0], /does not show its unit/);
});

test('a dashboard needs a question and stays under the chart limit', () => {
  const [d] = good();
  assert.match(
    errorsOf([{ ...d, question: 'Requests and failures.' }])[0],
    /no question/,
  );
  const many = Array.from({ length: 10 }, (_, i) => ({
    ...d.charts[1],
    id: `c${i}`,
    title: `Failed ${i} (%)`,
    question: `What share of requests failed in case ${i}?`,
    layout: { x: 0, y: i * 4, w: 12, h: 4 },
  }));
  assert.match(
    errorsOf([{ ...d, charts: many }])[0],
    /10 charts; the limit is 9/,
  );
});

test('person fields: counting is allowed, listing only in the one accounts table', () => {
  const listed = withChart('people', (c) => ({
    query: c.query.replace("dcount(['user.id'])", "count() by ['user.id']"),
  }));
  assert.match(
    errorsOf(listed)[0],
    /reads user\.id; only the "most-active-accounts" table/,
  );
  const email = withChart('people', (c) => ({
    query: `${c.query}\n| project ['user.email']`,
  }));
  assert.match(errorsOf(email)[0], /reads user\.email/);
  const [d] = good();
  const twice = [d, { ...d, name: 'Copy' }];
  assert.ok(errorsOf(twice).some((m) => /2 tables name accounts/.test(m)));
});

test('a story, an address, a visit or a token is refused everywhere, the accounts table too', () => {
  for (const field of [
    'story.id',
    'client.ip',
    'client.ip_hash',
    'http.path',
    'user.session_hash',
  ]) {
    const bad = withChart('most-active-accounts', (c) => ({
      query: c.query.replace(
        'requests = count()',
        `requests = count(), dcount(['${field}'])`,
      ),
    }));
    assert.ok(
      errorsOf(bad).some((m) => m.startsWith(`reads ${field};`)),
      field,
    );
  }
});

test('a table shows aggregates or named safe fields, never raw events', () => {
  const table = (query) =>
    errorsOf(withChart('most-active-accounts', () => ({ query })));
  const raw = {
    'take 20': "['fixture-logs'] | take 20",
    'where only':
      '[\'fixture-logs\'] | where event == "request" | top 20 by _time',
    wildcard:
      "['fixture-logs'] | summarize requests = count(), arg_max(_time, *) by kind | top 20 by requests",
    'project *': "['fixture-logs'] | project * | take 20",
    'project-away': "['fixture-logs'] | project-away ['story.slug'] | take 20",
    'unlisted field': "['fixture-logs'] | project _time, message | take 20",
    're-named field':
      "['fixture-logs'] | extend kind = message | project _time, kind | take 20",
    join: "['fixture-logs'] | summarize n = count() by kind | join (['other']) on kind | take 20",
  };
  for (const [name, query] of Object.entries(raw))
    assert.ok(
      table(query).some((m) =>
        /raw events|wildcard|name each column|keeps fields|shows message|redefines|columns cannot be checked/.test(
          m,
        ),
      ),
      `${name}: ${table(query).join('; ')}`,
    );
  const named =
    "['fixture-logs'] | where outcome == \"error\" | project _time, ['service.name'], route = ['http.route'], trace_id | top 20 by _time";
  assert.deepEqual(table(named), []);
  const [d] = good();
  const stream = [
    {
      ...d,
      charts: d.charts.map((c) =>
        c.id === 'failed'
          ? { ...c, type: 'LogStream', query: "['fixture-logs'] | take 20" }
          : c,
      ),
    },
  ];
  assert.ok(errorsOf(stream).some((m) => /returns raw events/.test(m)));
});

test('the search-only hashes of a person are refused everywhere, the accounts table too', () => {
  for (const field of ['user.id_hash', 'user.email_hash']) {
    const bad = withChart('most-active-accounts', (c) => ({
      query: c.query.replace(
        "by account = ['user.id']",
        `by account = ['user.id'], searcher = ['${field}']`,
      ),
    }));
    assert.ok(
      errorsOf(bad).some((m) => m.startsWith(`reads ${field};`)),
      field,
    );
  }
});

test('layout: outside the grid and overlaps are errors, an empty stretch is a warning', () => {
  const outside = withChart('people', () => ({
    layout: { x: 8, y: 2, w: 6, h: 4 },
  }));
  assert.match(errorsOf(outside)[0], /outside the 12-column grid/);
  const overlap = withChart('people', () => ({
    layout: { x: 4, y: 2, w: 6, h: 4 },
  }));
  assert.ok(errorsOf(overlap).some((m) => /overlaps "failed"/.test(m)));
  const gap = check(
    withChart('people', () => ({ layout: { x: 6, y: 2, w: 4, h: 4 } })),
  );
  assert.deepEqual(
    gap.map((f) => [f.level, f.message]),
    [['warning', 'row 2 of the layout has 2 empty column(s)']],
  );
});

test('judge: empty, dead columns, one point and too many rows', () => {
  const series = { type: 'TimeSeries' };
  assert.match(judge(series, [])[0].message, /returns no rows/);
  assert.deepEqual(
    judge(series, [
      { _time: 'a', n: 1 },
      { _time: 'b', n: 2 },
    ]),
    [],
  );
  assert.match(
    judge(series, [{ _time: 'a', n: 4 }])[0].message,
    /one point in time/,
  );
  const table = { type: 'Table' };
  const dead = judge(table, [
    { route: '/a', p95_ms: null, requests: 3 },
    { route: '/b', p95_ms: null, requests: 0 },
  ]);
  assert.deepEqual(
    dead.map((f) => f.level),
    ['error'],
  );
  assert.match(dead[0].message, /"p95_ms" is empty in every row/);
  const long = Array.from({ length: 26 }, (_, i) => ({
    route: `/r${i}`,
    requests: i + 1,
  }));
  assert.match(judge(table, long)[0].message, /26 rows; show at most 25/);
  assert.match(judge({ type: 'Pie' }, long.slice(0, 7))[0].message, /7 slices/);
});

test('a dashboard window becomes the CLI start time', () => {
  assert.equal(cliWindow('qr-now-7d'), '-7d');
  assert.equal(cliWindow(undefined), '-24h');
});

test("the live check reports a partial or estimated result, and never prints the CLI's words", () => {
  const rows = '{"_time":"a","n":1}\n{"_time":"b","n":2}\n';
  assert.deepEqual(readResult({ status: 0, stdout: rows, stderr: '' }), {
    rows: [
      { _time: 'a', n: 1 },
      { _time: 'b', n: 2 },
    ],
  });
  for (const stderr of [
    'Warning: query returned partial results',
    'warning: results are estimated',
    'Result truncated: row limit reached',
    '! Results are estimated',
  ]) {
    const got = readResult({ status: 0, stdout: rows, stderr });
    assert.equal(got.rows.length, 2);
    assert.match(got.warning ?? '', /incomplete or estimated/, stderr);
  }
  const onStdout = readResult({
    status: 0,
    stdout: `${rows}! Results are estimated\n`,
    stderr: '',
  });
  assert.match(onStdout.warning ?? '', /incomplete or estimated/);
  const secret = 'error: unknown field user.email = someone@example.com';
  const failed = readResult({ status: 1, stdout: '', stderr: secret });
  assert.match(failed.error, /exited with status 1/);
  assert.ok(!failed.error.includes('someone@example.com'));
});

test('the stats-page notes keep stats on Axiom only (LG-8)', () => {
  const notes = readFileSync(
    at('../../../.agents/skills/building-dashboards/references/web-app.md'),
    'utf8',
  );
  assert.match(notes, /Axiom only, over the last 30 days \(LG-8/);
  assert.doesNotMatch(notes, /comes from the database/);
});
