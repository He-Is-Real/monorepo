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

test('extra must be a plain literal object; anything the reader cannot resolve is an error', () => {
  const withExtra = (extra) =>
    editedRoot((src) =>
      src.replace('extra    = { showChart = true }', `extra    = ${extra}`),
    );
  const cases = {
    // Codex round 2: jsondecode hid a query override, and merge dropped it without a word.
    'merge with jsondecode': `merge({ showChart = true }, jsondecode("{\\"query\\":{\\"apl\\":\\"x\\"}}"))`,
    conditional: '{ showChart = true } == null ? {} : { showChart = true }',
    'nested call': '{ showChart = true, colours = { scheme = lower("BLUE") } }',
    reference: '{ showChart = local.ds }',
    interpolation: '{ customUnits = "${local.ds}" }',
  };
  for (const [name, extra] of Object.entries(cases)) {
    const problems = withExtra(extra);
    assert.ok(
      problems.some((p) =>
        /chart 3 of dashboard "good" has an extra that is not a plain literal object/.test(
          p,
        ),
      ),
      `${name}: ${problems.join('; ')}`,
    );
  }
  assert.deepEqual(
    withExtra('{ showChart = true, colours = ["Blue", "Red"], n = 2 }'),
    [],
  );
  const unresolved = editedRoot((src) =>
    src.replace(
      'question = "How many different signed-in people used the site?"',
      'question = upper("How many different signed-in people used the site?")',
    ),
  );
  assert.ok(
    unresolved.some((p) =>
      /chart "people" of dashboard "good" has a value the reader cannot resolve \(chart\.question\)/.test(
        p,
      ),
    ),
    unresolved.join('; '),
  );
});

test('an object key in a chart is a plain name, checked by its decoded spelling', () => {
  const withExtra = (extra) =>
    editedRoot((src) =>
      src.replace('extra    = { showChart = true }', `extra    = ${extra}`),
    );
  // Codex round 3: an interpolated key became `query` in OpenTofu and replaced the checked query.
  const templated = {
    interpolated: '{ showChart = true, "${local.k}" = { apl = "x" } }',
    directive:
      '{ showChart = true, "%{if true}query%{endif}" = { apl = "x" } }',
    nested: '{ showChart = true, colours = { "${local.k}" = "x" } }',
    'a dotted key': '{ showChart = true, local.k = "x" }',
  };
  for (const [name, extra] of Object.entries(templated)) {
    const problems = withExtra(extra);
    assert.ok(
      problems.some((p) =>
        /chart 3 of dashboard "good" has an object key that is not a plain name/.test(
          p,
        ),
      ),
      `${name}: ${problems.join('; ')}`,
    );
  }
  const escaped = withExtra(
    '{ showChart = true, "\\u0071uery" = { apl = "x" } }',
  );
  assert.ok(
    escaped.some((p) =>
      /sets query in extra, which would replace what is checked/.test(p),
    ),
    escaped.join('; '),
  );
  const outsideExtra = editedRoot((src) =>
    src.replace(
      'unit     = "people"',
      'unit     = "people"\n      "${local.k}" = "x"',
    ),
  );
  assert.ok(
    outsideExtra.some((p) =>
      /chart 3 of dashboard "good" has an object key that is not a plain name/.test(
        p,
      ),
    ),
    outsideExtra.join('; '),
  );
  const parenthesised = withExtra('{ showChart = true, (local.k) = "x" }');
  assert.ok(
    parenthesised.some((p) =>
      /has an extra that is not a plain literal object/.test(p),
    ),
    parenthesised.join('; '),
  );
  assert.deepEqual(
    withExtra('{ showChart = true, "customUnits" = "people" }'),
    [],
  );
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
    /reads user\.id; only the "most-active-accounts" and "most-active-ips" tables/,
  );
  const email = withChart('people', (c) => ({
    query: `${c.query}\n| project ['user.email']`,
  }));
  assert.match(errorsOf(email)[0], /reads user\.email/);
  const [d] = good();
  const twice = [d, { ...d, name: 'Copy' }];
  assert.ok(
    errorsOf(twice).some((m) =>
      /2 tables named "most-active-accounts" name accounts or addresses/.test(
        m,
      ),
    ),
  );
});

// DASH-2: the accounts table and the IP table are the only charts that may name an account or
// an IP address; every other chart is refused both.
const ipsTable = {
  id: 'most-active-ips',
  type: 'Table',
  title: 'Most active IP addresses',
  question: 'Which addresses sent the most requests, and from which accounts?',
  query:
    "['fixture-logs'] | where isnotempty(['client.ip']) | summarize requests = count(), accounts = make_set(['user.email'], 10) by ip = ['client.ip'] | top 20 by requests",
};

test('the accounts table and the IP table may name accounts and addresses; no other chart may (DASH-2)', () => {
  const accounts = withChart('most-active-accounts', () => ({
    query:
      "['fixture-logs'] | where isnotempty(['user.id']) | summarize requests = count(), ips = make_set(['client.ip'], 5) by email = ['user.email'], role = tostring(['user.role']) | top 20 by requests",
  }));
  assert.deepEqual(errorsOf(accounts), []);

  const [d] = good();
  const withIps = {
    ...d,
    charts: [
      ...d.charts,
      { ...ipsTable, layout: { x: 0, y: 12, w: 12, h: 6 }, options: {} },
    ],
  };
  assert.deepEqual(errorsOf([withIps]), []);

  // The same reads in any other chart are refused.
  const elsewhere = withChart('people', (c) => ({
    query: c.query.replace("dcount(['user.id'])", "count() by ['client.ip']"),
  }));
  assert.ok(
    errorsOf(elsewhere).some((m) =>
      /^reads client\.ip; only the "most-active-accounts" and "most-active-ips" tables/.test(
        m,
      ),
    ),
  );
  const renamed = {
    ...withIps,
    charts: withIps.charts.map((c) =>
      c.id === 'most-active-ips' ? { ...c, id: 'top-ips' } : c,
    ),
  };
  assert.ok(errorsOf([renamed]).some((m) => /^reads client\.ip;/.test(m)));
  assert.ok(errorsOf([renamed]).some((m) => /^reads user\.email;/.test(m)));

  // Each table once, and only as a table ending in top N.
  assert.ok(
    errorsOf([withIps, { ...withIps, name: 'Copy' }]).some((m) =>
      /2 tables named "most-active-ips"/.test(m),
    ),
  );
  const notTable = {
    ...withIps,
    charts: withIps.charts.map((c) =>
      c.id === 'most-active-ips' ? { ...c, type: 'TimeSeries' } : c,
    ),
  };
  assert.ok(errorsOf([notTable]).some((m) => /must be a table/.test(m)));
});

test('a story, an address hash, a visit or a token is refused everywhere, the two naming tables too', () => {
  for (const field of [
    'story.id',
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

test('a query reads only allowed fields, in every operator and spelling', () => {
  const chart = (id, query) => errorsOf(withChart(id, () => ({ query })));
  const refused = {
    // Codex round 2: a summarize hid its group-by fields from the check.
    'summarize by a body': [
      "['fixture-logs'] | summarize requests = count() by ['request.body'] | top 20 by requests",
      /^reads request\.body;/,
    ],
    // Codex round 2: a quoted name redefined an allowed field.
    'extend over an allowed name': [
      "['fixture-logs'] | extend ['http.route'] = ['request.body'] | project ['http.route'] | take 20",
      /^redefines http\.route;/,
    ],
    'summarize by an unlisted field': [
      "['fixture-logs'] | summarize requests = count() by ['client.os'] | top 20 by requests",
      /^reads client\.os, which is not on the allowed list/,
    ],
    'top by a forbidden field': [
      "['fixture-logs'] | summarize requests = count() by ['http.route'], ['story.title'] | top 20 by ['story.title']",
      /^reads story\.title;/,
    ],
    'where on a forbidden field': [
      "['fixture-logs'] | where ['story.body'] contains \"x\" | summarize requests = count() by ['http.route'] | top 20 by requests",
      /^reads story\.body;/,
    ],
    'where on an unlisted field': [
      "['fixture-logs'] | where message == \"x\" | summarize requests = count() by ['http.route'] | top 20 by requests",
      /^reads message;/,
    ],
    'bare dotted name': [
      "['fixture-logs'] | summarize requests = count() by request.body | top 20 by requests",
      /^reads request\.body;/,
    ],
    'indexed name': [
      "['fixture-logs'] | summarize requests = count() by tostring(request['body']) | top 20 by requests",
      /^reads request\.body;/,
    ],
    column_ifexists: [
      '[\'fixture-logs\'] | summarize requests = count() by t = tostring(column_ifexists("story.title", "")) | top 20 by requests',
      /^reads story\.title;/,
    ],
    'arg_max of a hash': [
      "['fixture-logs'] | summarize requests = count(), arg_max(_time, ['story.body_hash']) by ['http.route'] | top 20 by requests",
      /^reads story\.body_hash;/,
    ],
    'an alias read again': [
      "['fixture-logs'] | extend r = ['request.body'] | summarize requests = count() by r | top 20 by requests",
      /^reads request\.body;/,
    ],
    // Codex round 3: an aggregate named like a field hid the same field read in the group.
    'an aggregate alias before its group': [
      "['fixture-logs'] | summarize ['client.os'] = count() by os = tostring(['client.os']) | top 20 by os",
      /^reads client\.os, which is not on the allowed list/,
    ],
    'a group alias read in the same summarize': [
      "['fixture-logs'] | summarize requests = countif(isnotempty(r)) by r = ['request.body'] | top 20 by requests",
      /^reads request\.body;/,
    ],
    'an extend alias read in the same extend': [
      "['fixture-logs'] | extend ['story.title'] = 1, t = ['story.title'] | summarize requests = count() by t | top 20 by requests",
      /^reads story\.title;/,
    ],
    'an operator the check cannot read': [
      "['fixture-logs'] | parse message with * 'id=' id | summarize requests = count() by id | top 20 by requests",
      /^uses parse;/,
    ],
  };
  for (const [name, [query, want]] of Object.entries(refused)) {
    const got = chart('most-active-accounts', query);
    assert.ok(
      got.some((m) => want.test(m)),
      `${name}: ${got.join('; ')}`,
    );
  }
  // Counting people is allowed anywhere; a predicate on the id is not.
  assert.deepEqual(
    chart(
      'people',
      "['fixture-logs'] | summarize dcount(tostring(['user.id'])) by bin_auto(_time)",
    ),
    [],
  );
  assert.ok(
    chart(
      'people',
      `['fixture-logs'] | summarize dcountif(['user.id'], ['user.id'] == "u1") by bin_auto(_time)`,
    ).some((m) => /^reads user\.id; only the/.test(m)),
  );
  // Columns a query makes from allowed fields can be read again under their new name.
  assert.deepEqual(
    chart(
      'most-active-accounts',
      "['fixture-logs'] | where event == \"request\" | extend route_kind = strcat(['service.name'], \" \", ['http.route']) | summarize requests = count(), p95_ms = percentile(['http.duration_ms'], 95) by route_kind | top 20 by requests desc",
    ),
    [],
  );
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
  // Only Service health's table of every API endpoint may be longer (DASH-5).
  assert.deepEqual(judge({ type: 'Table', id: 'every-endpoint' }, long), []);
  assert.match(
    judge({ type: 'Table', id: 'slowest' }, long)[0].message,
    /26 rows/,
  );
  assert.match(judge({ type: 'Pie' }, long.slice(0, 7))[0].message, /7 slices/);
});

test('only the every-endpoint table may leave out "top N" (DASH-5)', () => {
  const unlimited = (id) =>
    check(
      withChart('most-active-accounts', (c) => ({
        id,
        query: c.query.replace(/\n\| top 20 by requests$/, ''),
      })),
    ).filter((f) => /has no row limit/.test(f.message));
  assert.equal(unlimited('routes').length, 1);
  assert.deepEqual(unlimited('every-endpoint'), []);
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

// LGG-1 (DASH-3's flag): whether a website page event looked signed in is a yes/no grouping any
// chart may use; it names no account, so the person fields stay refused beside it.
test('a chart may group page requests by user.signed_in, and still may not list accounts (LGG-1)', () => {
  const bySignedIn = withChart('people', (c) => ({
    query: c.query.replace(
      "dcount(['user.id']) by bin_auto(_time)",
      "count() by bin_auto(_time), signed_in = tostring(['user.signed_in'])",
    ),
  }));
  assert.deepEqual(errorsOf(bySignedIn), []);
  const withAccount = withChart('people', (c) => ({
    query: c.query.replace(
      "dcount(['user.id']) by bin_auto(_time)",
      "count() by bin_auto(_time), tostring(['user.signed_in']), ['user.id']",
    ),
  }));
  assert.match(errorsOf(withAccount)[0], /reads user\.id/);
});

// #367: the definition check runs on every CI run, against the real dashboards, so a rule broken
// in a dashboard file fails the pull request (errors only; warnings are advice).
test('CI runs the definition check on the real dashboards', () => {
  const ci = readFileSync(at('../../../.github/workflows/ci.yml'), 'utf8');
  assert.match(
    ci,
    /^\s*- run: node \.agents\/skills\/building-dashboards\/scripts\/check\.mjs\s*$/m,
  );
});
