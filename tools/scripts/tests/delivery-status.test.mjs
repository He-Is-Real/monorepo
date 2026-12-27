// tools/scripts/delivery-status.mjs (`pnpm delivery-status`), run in a small temporary repository with a
// stand-in `gh` that answers from a file.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const script = fileURLToPath(
  new URL('../delivery-status.mjs', import.meta.url),
);
const PAGE =
  '# Delivery status\n\nBefore.\n\n<!-- delivery-status:start -->\nold\n<!-- delivery-status:end -->\n\nAfter.\n';

const ticket = (number, state, stateReason, labels) => ({
  number,
  title: `Ticket ${number}`,
  state,
  stateReason,
  labels: { nodes: labels.map((name) => ({ name })) },
});
const open = (number, ...labels) =>
  ticket(number, 'OPEN', null, labels.length ? labels : ['feature']);
const done = (number) => ticket(number, 'CLOSED', 'COMPLETED', ['feature']);
const dropped = (number) =>
  ticket(number, 'CLOSED', 'NOT_PLANNED', ['feature']);
const epic = (title, labels, tickets, more = {}) => ({
  number: 1,
  title,
  body: `## What it gives people\r\n\r\n${title} sentence\r\n\r\n## Notes\r\n\r\nprivate notes`,
  state: 'OPEN',
  stateReason: null,
  labels: { nodes: ['EPIC', ...labels].map((name) => ({ name })) },
  subIssues: { nodes: tickets },
  ...more,
});

/** Runs the script on a branch whose one commit has this message; null epics means gh fails. */
function run(epics, { args = [], commit = 'work' } = {}) {
  const root = tempFolder('delivery-status-');
  try {
    const git = (...a) =>
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a],
        { cwd: root, stdio: 'pipe' },
      );
    mkdirSync(join(root, 'docs'));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'docs/delivery-status.md'), PAGE);
    // One EPIC a page, so reading every page is covered too.
    writeFileSync(join(root, 'epics.json'), JSON.stringify(epics));
    writeFileSync(
      join(root, 'bin/gh'),
      `#!/usr/bin/env node
const epics = require(${JSON.stringify(join(root, 'epics.json'))});
if (!epics) { console.error('no access'); process.exit(1); }
const at = Number(process.argv.find((a) => a.startsWith('after='))?.slice(6) ?? 0);
const pageInfo = { hasNextPage: at + 1 < epics.length, endCursor: String(at + 1) };
console.log(JSON.stringify({ data: { repository: { issues: { pageInfo, nodes: epics.slice(at, at + 1) } } } }));
`,
      { mode: 0o755 },
    );
    git('init', '-q');
    git('add', 'docs');
    git('commit', '-q', '--no-verify', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('commit', '-q', '--no-verify', '--allow-empty', '-m', commit);
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
      },
    });
    return {
      ...r,
      page: readFileSync(join(root, 'docs/delivery-status.md'), 'utf8'),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The page's table as plain lines: one for each row and fold, cells split by " | ". */
const lines = (page) =>
  page
    .slice(page.indexOf('<table>'), page.lastIndexOf('</table>'))
    .split('\n')
    .map((line) =>
      [...line.matchAll(/>([^<]+)</g)].map(([, cell]) => cell).join(' | '),
    )
    .filter(Boolean);

test('writes each feature EPIC with its tickets folded under it, and leaves the rest of the page alone', () => {
  const { status, stderr, page } = run([
    epic('Finished', ['feature'], [], { state: 'CLOSED' }),
    epic('Half', ['feature'], [done(2), open(3), open(4), dropped(5)]),
    epic('Checking', ['feature'], [done(6), dropped(7)]),
    epic('Later', ['feature'], []),
    epic('Dropped', ['feature'], [], {
      state: 'CLOSED',
      stateReason: 'NOT_PLANNED',
    }),
  ]);
  assert.equal(status, 0, stderr);
  assert.match(page, /^# Delivery status\n\nBefore\.\n/);
  assert.match(page, /\nAfter\.\n$/);
  assert.deepEqual(lines(page), [
    'EPIC | Status | Tickets done | What it gives people',
    'Finished | ✅ Done | 100% | Finished sentence',
    'Half | 🟡 Being built | 33% | Half sentence',
    '2 to do and 1 done',
    'Ticket | Status',
    'Ticket 3 | ⚪ To do',
    'Ticket 4 | ⚪ To do',
    'Ticket 2 | ✅ Done',
    'Checking | 🟡 Last check | 100% | Checking sentence',
    '1 done',
    'Ticket | Status',
    'Ticket 6 | ✅ Done',
    'Later | ⚪ Not started | 0% | Later sentence',
  ]);
  // A blank line inside the table would end the HTML and show the rest as text.
  const table = page.match(/<table>[\s\S]*<\/table>/)[0];
  assert.doesNotMatch(table, /\n\n/);
  // lines() reads only text inside tags, so no line may start outside one.
  assert.doesNotMatch(table, /^[^<]/m);
});

test('nothing private reaches the public page or the normal output', () => {
  const { page, stdout } = run([
    epic('Shown', ['feature'], [open(2)]),
    epic('Secret hole', ['security'], [open(3)]),
    epic('Upkeep', ['maintenance'], [open(4)]),
  ]);
  assert.match(page, /Shown/);
  assert.doesNotMatch(
    page + stdout,
    /Secret hole|Upkeep|private notes|Ticket [34]/,
  );
});

test('a ticket that is not purely a feature is counted, never named', () => {
  const { page } = run([
    epic(
      'Mixed',
      ['feature'],
      [open(2), open(3, 'security'), open(4, 'feature', 'qol'), open(5, 'x')],
    ),
    epic(
      'Upkeep',
      ['feature'],
      [ticket(6, 'CLOSED', 'COMPLETED', ['security']), open(7, 'maintenance')],
    ),
  ]);
  assert.doesNotMatch(page, /Ticket [34567]/);
  assert.deepEqual(
    lines(page).filter((l) => /Ticket \d|scenes|to do/.test(l)),
    [
      '4 to do',
      'Ticket 2 | ⚪ To do',
      '3 more behind the scenes | ⚪ To do',
      '1 to do and 1 done',
      '1 behind the scenes | ⚪ To do',
      '1 behind the scenes | ✅ Done',
    ],
  );
});

test('a bug in a feature EPIC changes nothing on the page, and the script asks to move it', () => {
  const built = [open(2), done(3)];
  const bugs = [open(4, 'bug'), open(5, 'feature', 'bug', 'security')];
  const clean = run([epic('Half', ['feature'], built)]);
  const mixed = run([epic('Half', ['feature'], [...built, ...bugs])]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.page, />50%</);
  assert.equal(mixed.page, clean.page);
  assert.match(mixed.stderr, /Bugs EPIC: #4, #5\n/);
  assert.doesNotMatch(mixed.stderr, /Ticket \d/);
  assert.equal(clean.stderr, '');

  // An open bug does not hold back a finished EPIC.
  const shut = run([
    epic('Shut', ['feature'], [done(3), ...bugs], { state: 'CLOSED' }),
  ]);
  assert.equal(shut.status, 0, shut.stderr);
  assert.match(shut.page, /✅ Done<\/td><td>100%/);

  const right = run([epic('Bugs', ['bug'], bugs)]);
  assert.equal(right.stderr, '');
});

test('a name with HTML or Markdown signs shows as written', () => {
  const odd = 'Use <b> & a|b __c';
  const { page } = run([epic(odd, ['feature'], [{ ...open(2), title: odd }])]);
  // The EPIC's title, its sentence and the ticket's title.
  assert.equal(page.split('Use &lt;b&gt; &amp; a|b __c').length - 1, 3);
  assert.doesNotMatch(page, /Use <b>/);
});

test('counts the tickets this change closes, named or in a commit', () => {
  const epics = [epic('Half', ['feature'], [open(2), open(3), open(30)])];
  const named = run(epics, { args: ['2'] }).page;
  assert.match(named, />33%</);
  assert.ok(lines(named).includes('Ticket 2 | ✅ Done'));
  assert.match(
    run(epics, { commit: 'Work\n\nCloses He-Is-Real/project#3' }).page,
    />33%</,
  );
  assert.match(run(epics, { commit: 'See He-Is-Real/project#3' }).page, />0%</);
  assert.match(
    run(epics, { args: ['1', '2', '3', '30'] }).page,
    /✅ Done<\/td><td>100%/,
  );
  assert.match(run(epics, { args: ['99'] }).stderr, /#99 is in no EPIC/);
});

test('stops and leaves the page unchanged when an EPIC would be missing or wrong, or GitHub is out of reach', () => {
  const cases = [
    [[epic('Untagged', [], [])], /exactly one category/],
    [[epic('Both', ['feature', 'bug'], [])], /exactly one category/],
    [[epic('Silent', ['feature'], [], { body: '' })], /What it gives people/],
    [
      [epic('Shut early', ['feature'], [open(2)], { state: 'CLOSED' })],
      /closed EPIC still has open tickets[\s\S]*Shut early/,
    ],
    [null, /can't read He-Is-Real\/project/],
  ];
  for (const [epics, message] of cases) {
    const r = run(epics);
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.equal(r.page, PAGE);
  }
});

test('an EPIC this change closes needs its tickets finished; a cancelled or non-feature one does not', () => {
  const early = run([epic('Early', ['feature'], [open(2)])], { args: ['1'] });
  assert.equal(early.status, 1);
  assert.match(early.stderr, /closed EPIC still has open tickets[\s\S]*Early/);
  assert.equal(early.page, PAGE);

  const fine = run([
    epic('Dropped', ['feature'], [open(2)], {
      state: 'CLOSED',
      stateReason: 'NOT_PLANNED',
    }),
    epic('Upkeep', ['maintenance'], [open(3)], { state: 'CLOSED' }),
    epic('Shown', ['feature'], [open(4)]),
  ]);
  assert.equal(fine.status, 0, fine.stderr);
  assert.match(fine.page, /Shown/);
});
