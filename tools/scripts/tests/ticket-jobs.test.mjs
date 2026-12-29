// The ticket jobs (tools/scripts/tickets): the duplicate finder, review tickets for due risks, the
// fields of security tickets and the full risk register. Each test runs the real script against a fake `gh` (fake-gh.mjs) that
// keeps made-up tickets in a state file, and a small register in a temporary checkout. Nothing here
// reaches GitHub.
//
//   node --test tools/scripts/tests/ticket-jobs.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  registerText as register,
  row as entry,
  setCell,
} from './risk-table.mjs';
import { tempFolder } from './temp-folder.mjs';

const tickets = fileURLToPath(new URL('../tickets/', import.meta.url));
const fakeGh = fileURLToPath(new URL('./fake-gh.mjs', import.meta.url));

// --- A checkout with a register, a fake gh and its state ------------------------------------------

const DECISIONS = `# Decision register

| Id   | Date       | Decided, in plain words | Now at | Status   | Source |
| ---- | ---------- | ----------------------- | ------ | -------- | ------ |
| AB-1 | 2026-01-01 | Cards stay              | x      | in force | x      |
`;

const full = (review, lastReviewed) => [
  [
    'What could happen',
    'because the store keeps one copy, a lost disk loses every card',
  ],
  ['Who it affects', 'everyone with a card'],
  ['Category', 'data loss'],
  ['Severity', '8'],
  ['Probability', '2 (one-off event: one unlikely thing)'],
  ['Score', '16/100 (medium)'],
  ['Treatment', 'accept'],
  ['How addressed or why left', 'a second copy costs more than the budget'],
  ['Decided', 'AB-1'],
  ['Review', review],
  ['Links', 'AB-1'],
  ['Status', 'accepted'],
  ['Raised', '2026-01-01'],
  ['Last reviewed', lastReviewed],
];

const security = (ticket) =>
  entry('RISK-002', `Security risk, details in project#${ticket}`, [
    ['Category', 'security'],
    ['Review', 'indefinite'],
    ['Links', `project#${ticket}`],
    ['Status', 'treating'],
    ['Raised', '2026-01-01'],
    ['Last reviewed', '2026-01-01'],
  ]);

const registerText = (risks = [], securityRisks = []) =>
  register('RISK-003', ...risks, ...securityRisks);

/** A temporary checkout (root), a bin folder holding the fake gh, and its state file. */
function world({
  issues = [],
  comments = {},
  labels = [],
  register,
  fail,
} = {}) {
  const dir = tempFolder('ticket-jobs-');
  const root = join(dir, 'monorepo');
  mkdirSync(join(root, 'docs/risks'), { recursive: true });
  mkdirSync(join(root, 'docs/decisions'), { recursive: true });
  if (register !== undefined)
    writeFileSync(join(root, 'docs/risks/register.md'), register);
  writeFileSync(join(root, 'docs/decisions/register.md'), DECISIONS);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\nexec "${process.execPath}" "${fakeGh}" "$@"\n`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const stateFile = join(dir, 'state.json');
  writeFileSync(
    stateFile,
    JSON.stringify({ issues, comments, labels, fail, writes: [] }),
  );
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const setState = (change) =>
    writeFileSync(stateFile, JSON.stringify({ ...state(), ...change }));
  const run = (script, ...args) => {
    const r = spawnSync(
      process.execPath,
      [join(tickets, script), '--repo', 'example/tickets', ...args],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FAKE_GH_STATE: stateFile,
        },
      },
    );
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { root, run, state, setState };
}

const ticket = (number, title, body, extra = {}) => ({
  number,
  title,
  body,
  state: 'open',
  ...extra,
});

// --- Duplicate finder ------------------------------------------------------------------------------

const UPLOADS = [
  ticket(
    1,
    'Video upload stops at ninety percent on slow phones',
    'The progress bar freezes near the end of a video upload on a slow phone connection.',
  ),
  ticket(
    2,
    'Choose a colour for the donate button',
    'The donate button should use the warm colour from the palette.',
  ),
  ticket(
    3,
    'Video upload freezes at ninety percent on a slow phone',
    'On slow phone connections the video upload progress bar freezes near the end.',
  ),
];

test('a new ticket close to another gets one comment listing it and the label, however often the job runs', () => {
  const w = world({ issues: UPLOADS });
  for (let run = 0; run < 2; run++) {
    const r = w.run('similar.mjs', '--issue', '3');
    assert.equal(r.code, 0, r.err);
  }
  const s = w.state();
  assert.equal(s.comments[3].length, 1);
  assert.match(s.comments[3][0].body, /^- #1 `Video upload stops/m);
  assert.doesNotMatch(s.comments[3][0].body, /#2/);
  assert.deepEqual(s.issues.find((i) => i.number === 3).labels, [
    'possible duplicate',
  ]);
  assert.ok(
    s.labels.includes('possible duplicate'),
    'the label is created when missing',
  );
  assert.ok(
    s.issues.every((i) => i.state === 'open'),
    'nothing is closed',
  );
});

test('a new ticket with no close ticket is left alone', () => {
  const w = world({
    issues: [
      ...UPLOADS,
      ticket(
        4,
        'Footer links to the charity register',
        'Add the charity number link to the footer.',
      ),
    ],
  });
  const r = w.run('similar.mjs', '--issue', '4');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /no close ticket/);
  assert.deepEqual(w.state().writes, []);
});

test('an EPIC, which groups tickets on its subject, never counts as a duplicate', () => {
  const issues = UPLOADS.map((t) =>
    t.number === 1 ? { ...t, labels: [{ name: 'EPIC' }] } : t,
  );
  const w = world({ issues });
  assert.match(w.run('similar.mjs', '--issue', '3').out, /#3: no close ticket/);
  assert.deepEqual(w.state().writes, []);
  assert.doesNotMatch(
    w.run('similar.mjs', 'video upload freezes at ninety percent').out,
    /#1/,
  );
});

test('closed tickets are matched too', () => {
  const issues = UPLOADS.map((t) =>
    t.number === 1 ? { ...t, state: 'closed' } : t,
  );
  const w = world({ issues });
  w.run('similar.mjs', '--issue', '3');
  assert.match(w.state().comments[3][0].body, /#1 .*\(closed, score/);
});

test("a quoted title can't mention people or link anything", () => {
  const issues = [
    ...UPLOADS.slice(0, 2),
    ticket(
      3,
      'Video upload stops at ninety percent @someone `x` see #2',
      UPLOADS[2].body + ' ' + UPLOADS[0].body,
    ),
    ticket(
      5,
      'Video upload freezes at ninety percent on a slow phone',
      UPLOADS[2].body,
    ),
  ];
  const w = world({ issues });
  w.run('similar.mjs', '--issue', '5');
  const line = w
    .state()
    .comments[5][0].body.split('\n')
    .find((l) => l.startsWith('- #3 '));
  assert.equal(line.split('`').length, 3, 'the whole title is one code span');
  assert.match(
    line,
    /^- #3 `Video upload stops at ninety percent @someone 'x' see #2` \(/,
  );
});

test('a dry run of the duplicate finder writes nothing and says what it would do', () => {
  const w = world({ issues: UPLOADS });
  const r = w.run('similar.mjs', '--issue', '3', '--dry-run');
  assert.equal(r.code, 0, r.err);
  assert.match(
    r.out,
    /dry run: would add the label "possible duplicate" to #3/,
  );
  assert.match(r.out, /dry run: would comment on #3/);
  assert.deepEqual(w.state().writes, []);
});

test('the duplicate finder fails when it cannot read the tickets', () => {
  const w = world({ issues: UPLOADS, fail: 'read' });
  const r = w.run('similar.mjs', '--issue', '3');
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 404/);
  assert.deepEqual(w.state().writes, []);
});

test('the duplicate finder fails when it cannot write', () => {
  const w = world({ issues: UPLOADS, fail: 'write' });
  const r = w.run('similar.mjs', '--issue', '3');
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 403/);
});

test('bugs:similar prints the close tickets for some words, and nothing else', () => {
  const w = world({ issues: UPLOADS });
  const r = w.run(
    'similar.mjs',
    'video',
    'upload',
    'freezes',
    'at',
    'ninety',
    'percent',
  );
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /#1 Video upload stops/);
  assert.match(r.out, /#3 Video upload freezes/);
  assert.doesNotMatch(r.out, /#2/);
  assert.deepEqual(w.state().writes, []);
  assert.match(
    w.run('similar.mjs', 'footer charity register').out,
    /No ticket in example\/tickets is close/,
  );
});

test('bugs:similar says how to fix gh when it cannot read the project repository', () => {
  const w = world({ issues: UPLOADS, fail: 'read' });
  const r = w.run('similar.mjs', 'video upload');
  assert.equal(r.code, 1);
  assert.match(
    r.err,
    /can't read example\/tickets with gh\. Run `gh auth status`/,
  );
});

// --- Review tickets --------------------------------------------------------------------------------

const DATED = (review, last = '2026-01-01') =>
  registerText([
    entry('RISK-001', 'One copy of the store', full(review, last)),
  ]);

test('a risk whose review date passed gets one review ticket, labelled, and no more on later runs', () => {
  const w = world({ register: DATED('2026-06-01') });
  for (const today of ['2026-06-02', '2026-06-03']) {
    const r = w.run('review-due.mjs', '--root', w.root, '--today', today);
    assert.equal(r.code, 0, r.err);
  }
  const s = w.state();
  assert.equal(s.issues.length, 1);
  const [t] = s.issues;
  assert.equal(t.title, 'Risk review: RISK-001');
  assert.deepEqual(t.labels, ['needs human input']);
  assert.ok(s.labels.includes('needs human input'));
  assert.match(
    t.body,
    /RISK-001 One copy of the store is due for review\. Its review date, 2026-06-01, has passed\./,
  );
  assert.match(t.body, /register\.md#risk-001$/m);
  assert.match(t.body, /ask the owner/);
  assert.deepEqual(s.comments, {}, 'no daily comment');
});

test('a risk not yet due, or reviewed since, gets no ticket', () => {
  for (const register of [
    DATED('2026-06-01'),
    DATED('2026-05-01', '2026-05-02'),
  ]) {
    const w = world({ register });
    const r = w.run(
      'review-due.mjs',
      '--root',
      w.root,
      '--today',
      '2026-06-01',
    );
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /0 due for review/);
    assert.deepEqual(w.state().writes, []);
  }
});

test('a closed review ticket is reopened with one comment when its risk falls due again', () => {
  const old = ticket(
    7,
    'Risk review: RISK-001',
    '<!-- ticket-jobs:risk-review RISK-001 due 2026-01-01 -->',
    { state: 'closed', closed_at: '2026-01-05T00:00:00Z' },
  );
  const w = world({
    issues: [old],
    register: DATED('2026-06-01', '2026-01-05'),
  });
  for (const today of ['2026-06-02', '2026-06-03'])
    w.run('review-due.mjs', '--root', w.root, '--today', today);
  const s = w.state();
  assert.equal(s.issues.length, 1, 'no second ticket');
  assert.equal(s.issues[0].state, 'open');
  assert.equal(s.comments[7].length, 1);
  assert.match(s.comments[7][0].body, /review date, 2026-06-01, has passed/);
});

test('an open review ticket gets one comment when its risk falls due again, and none daily', () => {
  const open = ticket(
    7,
    'Risk review: RISK-001',
    '<!-- ticket-jobs:risk-review RISK-001 due 2026-01-01 -->',
  );
  const w = world({
    issues: [open],
    register: DATED('2026-06-01', '2026-01-05'),
  });
  for (const today of ['2026-06-02', '2026-06-03'])
    w.run('review-due.mjs', '--root', w.root, '--today', today);
  assert.equal(w.state().comments[7].length, 1);
  assert.equal(w.state().issues.length, 1);
});

test('a risk reviewed "when project#N is done" falls due when that ticket is closed, by hand too', () => {
  const work = ticket(4, 'Some work', 'x', {
    state: 'closed',
    closed_at: '2026-03-10T12:00:00Z',
  });
  const w = world({
    issues: [work],
    register: DATED('when project#4 is done', '2026-01-01'),
  });
  w.run('review-due.mjs', '--root', w.root, '--today', '2026-03-11');
  const review = w
    .state()
    .issues.find((i) => i.title === 'Risk review: RISK-001');
  assert.match(
    review.body,
    /due when project#4 was done; that ticket closed on 2026-03-10/,
  );

  const later = world({
    issues: [work],
    register: DATED('when project#4 is done', '2026-03-10'),
  });
  later.run('review-due.mjs', '--root', later.root, '--today', '2026-03-11');
  assert.deepEqual(
    later.state().writes,
    [],
    'Last reviewed on the closing day clears it',
  );

  const openWork = world({
    issues: [{ ...work, state: 'open', closed_at: null }],
    register: DATED('when project#4 is done'),
  });
  openWork.run(
    'review-due.mjs',
    '--root',
    openWork.root,
    '--today',
    '2026-03-11',
  );
  assert.deepEqual(openWork.state().writes, []);
});

const LINKED = (last = '2026-01-01') =>
  setCell(DATED('indefinite', last), 'Links', 'AB-1', 'AB-1, project#4');

test('a risk whose linked ticket closed as completed falls due once, until the owner has looked (TK9)', () => {
  const fixed = ticket(4, 'A slow list', 'x', {
    state: 'closed',
    state_reason: 'completed',
    closed_at: '2026-03-10T12:00:00Z',
  });
  const w = world({ issues: [fixed], register: LINKED() });
  for (const today of ['2026-03-11', '2026-03-12']) {
    const r = w.run('review-due.mjs', '--root', w.root, '--today', today);
    assert.equal(r.code, 0, r.err);
  }
  const { issues, comments } = w.state();
  assert.equal(issues.length, 2);
  assert.equal(issues[1].title, 'Risk review: RISK-001');
  assert.match(
    issues[1].body,
    /project#4, which the entry links, closed as completed on 2026-03-10/,
  );
  assert.match(issues[1].body, /delete the entry and its markers/);
  assert.deepEqual(comments, {});

  const seen = world({ issues: [fixed], register: LINKED('2026-03-10') });
  seen.run('review-due.mjs', '--root', seen.root, '--today', '2026-03-11');
  assert.deepEqual(seen.state().writes, []);
});

test('each new reason for a review is said once in the one review ticket, while an older one waits (TK9)', () => {
  const done = (number, day) =>
    ticket(number, `Work ${number}`, 'x', {
      state: 'closed',
      state_reason: 'completed',
      closed_at: `2026-03-${day}T12:00:00Z`,
    });
  for (const [review, first] of [
    ['2026-03-01', /review date, 2026-03-01, has passed/],
    ['when project#3 is done', /due when project#3 was done/],
    ['indefinite', /project#3, which the entry links/],
  ]) {
    const w = world({
      issues: [done(3, '02')],
      register: setCell(
        DATED(review),
        'Links',
        'AB-1',
        `AB-1, ${review === '2026-03-01' ? '' : 'project#3, '}project#4, project#5`,
      ),
    });
    const run = (today) => {
      const r = w.run('review-due.mjs', '--root', w.root, '--today', today);
      assert.equal(r.code, 0, r.err);
    };
    run('2026-03-03');
    const reviewTicket = w.state().issues.at(-1);
    assert.match(reviewTicket.body, first);
    assert.deepEqual(w.state().comments, {}, review);

    // Two more tickets finish on one day, one of them after that day's run.
    w.setState({ issues: [...w.state().issues, done(4, '10')] });
    run('2026-03-10');
    w.setState({ issues: [...w.state().issues, done(5, '10')] });
    run('2026-03-11');
    run('2026-03-12');
    const { issues, comments } = w.state();
    assert.equal(
      issues.filter((i) => i.title === 'Risk review: RISK-001').length,
      1,
    );
    const said = comments[reviewTicket.number].map((c) => c.body);
    assert.equal(said.length, 2, review);
    assert.match(said[0], /project#4, which the entry links/);
    assert.match(said[1], /project#5, which the entry links/);
  }
});

test('an accepted bug, whose ticket closed as not planned, keeps its entry (TK9)', () => {
  for (const extra of [
    { state: 'closed', state_reason: 'not_planned' },
    { state: 'closed', state_reason: 'duplicate' },
    { state: 'open', state_reason: 'reopened' },
  ]) {
    const w = world({
      issues: [
        ticket(4, 'A slow list', 'x', {
          closed_at: extra.state === 'closed' ? '2026-03-10T12:00:00Z' : null,
          ...extra,
        }),
      ],
      register: LINKED(),
    });
    const r = w.run(
      'review-due.mjs',
      '--root',
      w.root,
      '--today',
      '2026-03-11',
    );
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(w.state().writes, [], extra.state_reason);
  }
});

test('a dry run of the review job writes nothing and says what it would do', () => {
  const old = ticket(7, 'Risk review: RISK-001', '', {
    state: 'closed',
    closed_at: '2026-01-05T00:00:00Z',
  });
  const w = world({ issues: [old], register: DATED('2026-06-01') });
  const r = w.run(
    'review-due.mjs',
    '--root',
    w.root,
    '--today',
    '2026-06-02',
    '--dry-run',
  );
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /dry run: would create the label "needs human input"/);
  assert.match(r.out, /dry run: would reopen #7/);
  assert.match(r.out, /dry run: would comment on #7/);
  assert.deepEqual(w.state().writes, []);
});

test('a renamed review ticket is still the one ticket of its risk', () => {
  const w = world({ register: DATED('2026-06-01') });
  const run = (today) =>
    w.run('review-due.mjs', '--root', w.root, '--today', today);
  run('2026-06-02');
  const [t] = w.state().issues;
  w.setState({ issues: [{ ...t, title: 'Look at the store again' }] });
  assert.equal(run('2026-06-03').code, 0);
  assert.equal(w.state().issues.length, 1);
  assert.deepEqual(w.state().comments, {});
});

test("a ticket that only quotes a review ticket's marker is left alone", () => {
  const quoting = ticket(
    3,
    'Tidy the ticket jobs',
    'For example:\n<!-- ticket-jobs:risk-review RISK-001 due 2026-06-01 -->',
    { state: 'closed' },
  );
  const w = world({ issues: [quoting], register: DATED('2026-06-01') });
  w.run('review-due.mjs', '--root', w.root, '--today', '2026-06-02');
  const { issues, comments } = w.state();
  assert.deepEqual(issues[0], quoting);
  assert.deepEqual(comments, {});
  assert.equal(issues[1].title, 'Risk review: RISK-001');
});

test('both daily jobs fail on a register that breaks its own format', () => {
  const good = DATED('2026-06-01');
  for (const [from, to] of [
    ['</a>RISK-001', '</a>RISK-1'],
    ['| Review |', '| Reviwe |'],
    ['| 2026-06-01 |', '| 2026-02-30 |'],
    ['| data loss |', '| data lost |'],
  ]) {
    assert.ok(good.includes(from));
    const w = world({ register: good.replace(from, to) });
    for (const job of ['review-due.mjs', 'security-fields.mjs']) {
      const r = w.run(job, '--root', w.root, '--today', '2026-06-02');
      assert.equal(r.code, 1, `${job}: ${to}`);
      assert.match(r.err, /docs\/risks\/register\.md/);
    }
    assert.deepEqual(w.state().writes, []);
  }
});

test('the review job fails when it cannot read the register or the tickets', () => {
  const noRegister = world({});
  const r1 = noRegister.run('review-due.mjs', '--root', noRegister.root);
  assert.equal(r1.code, 1);
  assert.match(r1.err, /can't read .*docs\/risks\/register\.md/);

  const noTickets = world({ register: DATED('2026-06-01'), fail: 'read' });
  const r2 = noTickets.run(
    'review-due.mjs',
    '--root',
    noTickets.root,
    '--today',
    '2026-06-02',
  );
  assert.equal(r2.code, 1);
  assert.match(r2.err, /HTTP 404/);
  assert.deepEqual(noTickets.state().writes, []);
});

// --- Security ticket fields ------------------------------------------------------------------------

const PRIVATE = [
  '- What could happen: because a door is open, someone walks in, leading to lost cards',
  '- Who it affects: everyone with a card',
  '- Severity: 8',
  '- Probability: 2 (one-off event: one unlikely thing)',
  '- Score: 16/100 (medium)',
  '- Treatment: reduce',
  '- How addressed or why left: the door gets a lock',
  '- Decided: AB-1',
];
const SECURE = registerText([], [security(9)]);
const body = (lines) =>
  ['Some words about the hole.', '', ...lines, '', 'More notes.'].join('\n');

test('a security ticket missing fields gets one comment naming them, kept up to date, and marked done once fixed', () => {
  const missing = PRIVATE.filter(
    (l) => !l.startsWith('- Severity') && !l.startsWith('- Who'),
  );
  const w = world({
    issues: [ticket(9, 'The hole', body(missing))],
    register: SECURE,
  });
  for (let run = 0; run < 2; run++) {
    const r = w.run('security-fields.mjs', '--root', w.root);
    assert.equal(r.code, 0, r.err);
  }
  let s = w.state();
  assert.equal(s.comments[9].length, 1);
  assert.match(s.comments[9][0].body, /missing "Who it affects:", "Severity:"/);
  assert.equal(s.writes.length, 1, 'the second run changes nothing');

  // A wrong score: the same comment now says that instead.
  const wrong = PRIVATE.map((l) =>
    l.startsWith('- Score') ? '- Score: 17/100 (medium)' : l,
  );
  w.setState({ issues: [ticket(9, 'The hole', body(wrong))] });
  w.run('security-fields.mjs', '--root', w.root);
  s = w.state();
  assert.equal(s.comments[9].length, 1);
  assert.match(s.comments[9][0].body, /Score 17 is not Severity × Probability/);
  assert.doesNotMatch(s.comments[9][0].body, /missing/);

  w.setState({ issues: [ticket(9, 'The hole', body(PRIVATE))] });
  w.run('security-fields.mjs', '--root', w.root);
  w.run('security-fields.mjs', '--root', w.root);
  s = w.state();
  assert.equal(s.comments[9].length, 1);
  assert.match(s.comments[9][0].body, /^Done:/m);
  assert.ok(
    s.writes.every((x) => !/^issues\/\d+$/.test(x.route)),
    "the ticket's own text is never edited",
  );
  assert.equal(s.issues[0].body, body(PRIVATE));
});

test('a security ticket whose fields pass gets no comment', () => {
  const w = world({
    issues: [ticket(9, 'The hole', body(PRIVATE))],
    register: SECURE,
  });
  const r = w.run('security-fields.mjs', '--root', w.root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /RISK-002: #9 passes/);
  assert.deepEqual(w.state().writes, []);
});

test('a security ticket checks Treatment against the public Status, and the Decided id', () => {
  const lines = PRIVATE.map((l) =>
    l.startsWith('- Treatment')
      ? '- Treatment: accept'
      : l.startsWith('- Decided')
        ? '- Decided: ZZ-9'
        : l,
  );
  const w = world({
    issues: [ticket(9, 'The hole', body(lines))],
    register: SECURE,
  });
  w.run('security-fields.mjs', '--root', w.root);
  const comment = w.state().comments[9][0].body;
  assert.match(
    comment,
    /Status treating needs Treatment reduce, avoid or share/,
  );
  assert.match(comment, /Decided names ZZ-9, which has no row/);
});

test('a value quoted from a security ticket stays plain text: no mention, link or image', () => {
  const lines = PRIVATE.map((l) =>
    l.startsWith('- Severity')
      ? '- Severity: @someone #12 `[a](mailto:b@example.com) ![c](//example.com/d)'
      : l,
  );
  const w = world({
    issues: [ticket(9, 'The hole', body(lines))],
    register: SECURE,
  });
  w.run('security-fields.mjs', '--root', w.root);
  const comment = w.state().comments[9][0].body;
  // One code span holds the whole line, so GitHub renders none of it.
  assert.match(
    comment,
    /^- \[ \] `[^`]*@someone #12 '\[a\]\(mailto:b@example\.com\) !\[c\]\(\/\/example\.com\/d\)[^`]*`$/m,
  );
});

test('a dry run of the security check writes nothing and says what it would do', () => {
  const w = world({
    issues: [ticket(9, 'The hole', body([]))],
    register: SECURE,
  });
  const r = w.run('security-fields.mjs', '--root', w.root, '--dry-run');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /dry run: would comment on #9/);
  assert.deepEqual(w.state().writes, []);
});

test('the security check fails when it cannot read the register or a ticket', () => {
  const noRegister = world({});
  assert.equal(
    noRegister.run('security-fields.mjs', '--root', noRegister.root).code,
    1,
  );
  const noTicket = world({ issues: [], register: SECURE });
  const r = noTicket.run('security-fields.mjs', '--root', noTicket.root);
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 404/);
});

test('with no security entries, the security check reads no ticket', () => {
  const w = world({ register: DATED('indefinite'), fail: 'read' });
  const r = w.run('security-fields.mjs', '--root', w.root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /0 security risks/);
});

// --- The full risk register ------------------------------------------------------------------------

const FULL_TITLE = "Full risk register (generated, don't edit)";
const TWO_RISKS = registerText(
  [
    entry(
      'RISK-001',
      'One copy of the cards',
      full('indefinite', '2026-01-01'),
    ),
  ],
  [security(9)],
);
// Severity 10 × probability 2: above RISK-001's score of 16.
const WORSE = PRIVATE.map((l) =>
  l.startsWith('- Severity')
    ? '- Severity: 10'
    : l.startsWith('- Score')
      ? '- Score: 20/100 (medium)'
      : l,
);
const hole = (lines, title = 'Accepted risk: the door is open') =>
  ticket(9, title, body(lines));
const build = (w, today = '2026-06-01', ...args) =>
  w.run(
    'full-register.mjs',
    '--issue',
    '20',
    '--root',
    w.root,
    '--today',
    today,
    ...args,
  );
const empty = ticket(20, FULL_TITLE, 'The register goes here.');
const fullTicket = (w) => w.state().issues.find((i) => i.number === 20);
const rows = (text) => text.split('\n').filter((l) => /^\| \[RISK-/.test(l));

test("the full register is one ticket holding every risk, a security risk's private fields and name included, by real score", () => {
  const w = world({ issues: [hole(WORSE), empty], register: TWO_RISKS });
  const r = build(w);
  assert.equal(r.code, 0, r.err);
  const t = fullTicket(w);
  const [first, second, ...rest] = rows(t.body);
  assert.deepEqual(rest, []);
  assert.match(
    first,
    /RISK-002.*\| The door is open \| 20\/100 \(medium\) \| 10 \|/,
  );
  assert.match(first, /someone walks in, leading to lost cards/);
  assert.match(first, /\| the door gets a lock \| reduce \| treating \|/);
  assert.match(first, /\| #9 \|/);
  assert.match(
    second,
    /RISK-001.*\| One copy of the cards \| 16\/100 \(medium\) \|/,
  );
  assert.equal(
    w.state().issues[0].body,
    body(WORSE),
    'the source is not edited',
  );
});

test('the full register is written again only when a risk changed, and keeps its ticket', () => {
  const w = world({ issues: [hole(PRIVATE), empty], register: TWO_RISKS });
  build(w, '2026-06-01');
  assert.equal(build(w, '2026-06-02').code, 0);
  assert.equal(w.state().writes.length, 1, 'a new day alone changes nothing');

  const [, generated] = w.state().issues;
  w.setState({ issues: [hole(WORSE), generated] });
  build(w, '2026-06-03');
  const t = fullTicket(w);
  assert.match(t.body, /Last changed: 2026-06-03/);
  assert.match(rows(t.body)[0], /RISK-002.*20\/100 \(medium\)/);
});

test('a full register that someone edited, renamed or closed is put back', () => {
  const w = world({ issues: [hole(PRIVATE), empty], register: TWO_RISKS });
  build(w);
  const [source, good] = w.state().issues;
  for (const change of [
    { body: 'My own notes.' },
    { title: 'Risks' },
    { state: 'closed' },
    { title: 'Risks', body: 'My own notes.', state: 'closed' },
    { body: good.body.replace(/ It is checked against.*/, '') },
  ]) {
    w.setState({ issues: [source, { ...good, ...change }] });
    assert.equal(build(w).code, 0);
    const { issues } = w.state();
    assert.equal(issues.length, 2, JSON.stringify(change));
    assert.equal(issues[1].title, good.title);
    assert.equal(issues[1].body, good.body);
    assert.equal(issues[1].state, 'open');
  }
});

test('the full register job writes only to the ticket it is given, whatever others are called', () => {
  const namesake = ticket(3, FULL_TITLE, 'An old idea.', { state: 'closed' });
  const w = world({
    issues: [namesake, hole(PRIVATE), empty],
    register: TWO_RISKS,
  });
  assert.equal(build(w).code, 0);
  assert.deepEqual(w.state().issues[0], namesake);
  assert.deepEqual(
    w.state().writes.map((x) => x.route),
    ['issues/20'],
  );
  const r = w.run('full-register.mjs', '--root', w.root);
  assert.equal(r.code, 1);
  assert.match(r.err, /--issue takes the number/);
});

test('the last good full register stays when a private field is missing or a ticket cannot be read', () => {
  const w = world({ issues: [hole(PRIVATE), empty], register: TWO_RISKS });
  build(w);
  const [, good] = w.state().issues;
  const writes = w.state().writes.length;
  const noScore = PRIVATE.filter((l) => !l.startsWith('- Score'));
  w.setState({ issues: [hole(noScore), good] });
  const missing = build(w);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /RISK-002 \(#9\): missing "Score:"/);
  for (const date of ['2026-02-31', '2026-02-289']) {
    const lines = PRIVATE.map((l) =>
      l.startsWith('- Decided') ? `- Decided: "Yes", ${date}` : l,
    );
    w.setState({ issues: [hole(lines), good] });
    const badDate = build(w);
    assert.equal(badDate.code, 1, date);
    assert.match(badDate.err, /a real date/);
  }
  w.setState({ issues: [good] });
  const unread = build(w);
  assert.equal(unread.code, 1);
  assert.match(unread.err, /HTTP 404/);
  assert.equal(w.state().writes.length, writes);
});

test("a ticket's words stay plain text in the full register: no broken row, mention, link or image", () => {
  const lines = PRIVATE.map((l) =>
    l.startsWith('- Who')
      ? '- Who it affects: @someone | ![c](//example.com/d) <b>all</b> `x`'
      : l,
  );
  const w = world({ issues: [hole(lines), empty], register: TWO_RISKS });
  assert.equal(build(w).code, 0);
  const row = rows(fullTicket(w).body).find((l) => l.includes('RISK-002'));
  assert.ok(
    row.includes(
      '| @\u200bsomeone \\| !\\[c\\](//example.com/d) \\<b\\>all\\</b\\> x |',
    ),
    row,
  );
});

test('a dry run of the full register writes nothing and says what it would do', () => {
  const w = world({ issues: [hole(PRIVATE), empty], register: TWO_RISKS });
  const r = build(w, '2026-06-01', '--dry-run');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /dry run: would rewrite #20/);
  assert.deepEqual(w.state().writes, []);
});

test('the duplicate finder never offers the full register, which repeats other tickets', () => {
  const w = world({ issues: [hole(PRIVATE), empty], register: TWO_RISKS });
  build(w);
  const r = w.run('similar.mjs', 'someone walks in, leading to lost cards');
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /Full risk register/);
});
