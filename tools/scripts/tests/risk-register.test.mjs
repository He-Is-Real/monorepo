// The risk register's checks: its entries and markers (docs-check.mjs, docs-check/risks.mjs), the
// --base checks (ids and due reviews, docs-check/since-base.mjs), the pull-request description lines
// (pr-risk-line.mjs) and the hooks (risk-hook.mjs). Each test
// builds a small repository from the docs-check good fixture plus a register and one marked file.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  registerText as register,
  row as entry,
  setCell,
  table,
} from './risk-table.mjs';
import { band } from '../docs-check/risks.mjs';
import { tempFolder } from './temp-folder.mjs';

const scripts = fileURLToPath(new URL('..', import.meta.url));
const good = fileURLToPath(
  new URL('./fixtures/docs-check/good', import.meta.url),
);
const REGISTER = 'docs/risks/register.md';
const CODE = 'src/store.ts';
// Split so this file holds no marker itself.
const MARK = (id) => `// risk${': '}${id}`;

const FULL = [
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
  ['Review', 'indefinite'],
  ['Links', `REQ-BRW-001, AB-1, ${CODE}`],
  ['Status', 'accepted'],
  ['Raised', '2026-01-01'],
  ['Last reviewed', '2026-01-02'],
];
const GOOD = register(
  'RISK-002',
  entry('RISK-001', 'One copy of the store', FULL),
);

const env = { ...process.env };
delete env.GITHUB_STEP_SUMMARY;
const gitEnv = {
  ...env,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const write = (root, file, text) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const read = (root, file) => readFileSync(join(root, file), 'utf8');
const set = (root, field, from, to) =>
  write(root, REGISTER, setCell(read(root, REGISTER), field, from, to));

// A copy of the good fixture with GOOD as the register and CODE marked for RISK-001.
const repo = () => {
  const root = tempFolder('risk-register-');
  cpSync(good, root, { recursive: true });
  write(root, REGISTER, GOOD);
  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 1;\n`);
  write(root, 'src/other.ts', 'export const other = 1;\n');
  return root;
};
const git = (root, ...args) =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'commit.gpgsign=false',
      '-c',
      'init.defaultBranch=main',
      ...args,
    ],
    { encoding: 'utf8', env: gitEnv },
  );
// The same as repo(), as a git repository whose first commit is the merge base, tagged "base".
const gitRepo = () => {
  const root = repo();
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'tag', 'base');
  return root;
};
const commit = (root, message, date = '2026-03-01T12:00:00Z') => {
  git(root, 'add', '-A');
  execFileSync(
    'git',
    ['-C', root, '-c', 'commit.gpgsign=false', 'commit', '-qm', message],
    { env: { ...gitEnv, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } },
  );
};

const node = (script, args, { input = '', extra = {} } = {}) =>
  spawnSync(process.execPath, [join(scripts, script), ...args], {
    encoding: 'utf8',
    input,
    env: { ...env, ...extra },
  });
const docsCheck = (root, args = [], today = '2026-06-01') =>
  node('docs-check.mjs', ['--root', root, ...args], {
    extra: { RISK_REVIEW_TODAY: today },
  });
const passes = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);
const failsWith = (r, text) => {
  assert.notEqual(r.status, 0, `expected a failure with "${text}"`);
  assert.ok(r.stderr.includes(text), `no "${text}" in:\n${r.stderr}`);
};

// --- Entries and markers (pnpm docs:check) ------------------------------------------------------

test('a register with a full entry and its marker passes', () => {
  passes(docsCheck(repo()));
});

const entryFailures = [
  ['a missing field', (r) => set(r, 'Severity', '8', ''), 'missing Severity'],
  [
    'columns out of order',
    (r) =>
      write(
        r,
        REGISTER,
        GOOD.replace('| Score | Severity |', '| Severity | Score |'),
      ),
    "the table's columns must be ID, Risk, Score, Severity",
  ],
  [
    'a row with a cell too many',
    (r) =>
      write(
        r,
        REGISTER,
        GOOD.replace('everyone with a card', 'everyone | with a card'),
      ),
    'RISK-001 has 18 cells and the table has 17 columns',
  ],
  [
    'a row whose anchor names another risk',
    (r) => write(r, REGISTER, GOOD.replace('id="risk-001"', 'id="risk-002"')),
    "a risk's row starts with",
  ],
  [
    'a line under the column names that is too short',
    (r) => write(r, REGISTER, GOOD.replace(/^\| --- .*$/m, '| --- |')),
    'must hold "---" 17 times',
  ],
  [
    'a line under the column names that holds more than dashes',
    (r) => write(r, REGISTER, GOOD.replace('| --- |', '| &nbsp;--- |')),
    'must hold "---" 17 times',
  ],
  [
    'a row after a blank line with its id in backticks',
    (r) =>
      write(
        r,
        REGISTER,
        `${GOOD}\n| \`RISK-001\` | Another | 16/100 (medium) |\n`,
      ),
    'this risk is outside the table',
  ],
  [
    'a row after a blank line',
    (r) => write(r, REGISTER, GOOD.replace('| <a id', '\n| <a id')),
    'this risk is outside the table',
  ],
  [
    'a row without its first bar',
    (r) => write(r, REGISTER, GOOD.replace('| <a id', '<a id')),
    'this risk is outside the table',
  ],
  [
    'a second table of risks',
    (r) =>
      write(
        r,
        REGISTER,
        `${GOOD}\n## More\n\n${table(entry('RISK-001', 'Another', FULL))}`,
      ),
    'a second table of risks',
  ],
  [
    'no table',
    (r) => write(r, REGISTER, GOOD.replace(/^\|.*$/gm, '')),
    'no table with the columns ID, Risk',
  ],
  [
    'a category not on the list',
    (r) => set(r, 'Category', 'data loss', 'weather'),
    'Category "weather"',
  ],
  [
    'a severity out of range',
    (r) => set(r, 'Severity', '8', '11'),
    'Severity "11"',
  ],
  ['a severity of 0', (r) => set(r, 'Severity', '8', '0'), 'Severity "0"'],
  [
    'a score on the old scale',
    (r) => set(r, 'Score', '16/100 (medium)', '16 (high)'),
    'Score must be',
  ],
  [
    'a probability of 0',
    (r) =>
      set(
        r,
        'Probability',
        '2 (one-off event: one unlikely thing)',
        '0 (one-off event: one unlikely thing)',
      ),
    'Probability must be',
  ],
  [
    'a probability above 10',
    (r) =>
      set(
        r,
        'Probability',
        '2 (one-off event: one unlikely thing)',
        '11 (one-off event: one unlikely thing)',
      ),
    'Probability must be',
  ],
  [
    'a probability without its reading',
    (r) => set(r, 'Probability', '2 (one-off event: one unlikely thing)', '2'),
    'Probability must be',
  ],
  [
    'a probability with an unknown reading',
    (r) =>
      set(
        r,
        'Probability',
        '2 (one-off event: one unlikely thing)',
        '2 (gut feeling: rare)',
      ),
    'Probability must be',
  ],
  [
    'a score that is not the product',
    (r) => set(r, 'Score', '16/100 (medium)', '17/100 (medium)'),
    'is not Severity × Probability',
  ],
  [
    'a score in the wrong band',
    (r) => set(r, 'Score', '16/100 (medium)', '16/100 (high)'),
    'in the band "medium"',
  ],
  [
    'accept without Decided',
    (r) => set(r, 'Decided', 'AB-1', ''),
    'Treatment accept needs Decided',
  ],
  [
    'Decided naming no register row',
    (r) => set(r, 'Decided', 'AB-1', 'ZZ-9'),
    'Decided names ZZ-9, which has no row',
  ],
  [
    'Decided in words without quotes or a date',
    (r) => set(r, 'Decided', 'AB-1', 'the owner said so'),
    "owner's exact words in quotes with the date",
  ],
  [
    'reduce without a ticket in Links',
    (r) => {
      set(r, 'Treatment', 'accept', 'reduce');
      set(r, 'Status', 'accepted', 'treating');
    },
    'Treatment reduce needs the ticket',
  ],
  [
    'Status accepted with Treatment reduce',
    (r) => {
      set(r, 'Treatment', 'accept', 'reduce');
      set(
        r,
        'Links',
        `REQ-BRW-001, AB-1, ${CODE}`,
        `REQ-BRW-001, project#3, ${CODE}`,
      );
    },
    'Status accepted needs Treatment accept',
  ],
  [
    'a Status not on the list',
    (r) => set(r, 'Status', 'accepted', 'parked'),
    'Status "parked"',
  ],
  [
    'a Review in another form',
    (r) => set(r, 'Review', 'indefinite', 'next spring'),
    'Review "next spring"',
  ],
  [
    'Last reviewed before Raised',
    (r) => set(r, 'Last reviewed', '2026-01-02', '2025-12-31'),
    'is before Raised',
  ],
  [
    'a Links rule id that does not exist',
    (r) =>
      set(
        r,
        'Links',
        `REQ-BRW-001, AB-1, ${CODE}`,
        `REQ-BRW-009, AB-1, ${CODE}`,
      ),
    'names REQ-BRW-009, which no rule file has',
  ],
  [
    'a Links path that does not exist',
    (r) =>
      set(
        r,
        'Links',
        `REQ-BRW-001, AB-1, ${CODE}`,
        `REQ-BRW-001, AB-1, src/gone.ts`,
      ),
    'names "src/gone.ts", which is not a ticket',
  ],
  [
    'a "What could happen" of 30 words or more',
    (r) =>
      set(
        r,
        'What could happen',
        'because the store keeps one copy, a lost disk loses every card',
        'word '.repeat(30).trim(),
      ),
    '"What could happen" is 30 words',
  ],
  [
    'a duplicate id',
    (r) =>
      write(
        r,
        REGISTER,
        register(
          'RISK-002',
          entry('RISK-001', 'A', FULL),
          entry('RISK-001', 'B', FULL),
        ),
      ),
    'duplicate id RISK-001',
  ],
  [
    'an id at or above Next id',
    (r) =>
      write(r, REGISTER, register('RISK-001', entry('RISK-001', 'A', FULL))),
    'at or above "Next id: RISK-001"',
  ],
  [
    'no Next id line',
    (r) => write(r, REGISTER, read(r, REGISTER).replace(/^Next id: .*$/m, '')),
    'no "Next id: RISK-<NNN> (last added',
  ],
  [
    'last added with another title than its entry',
    (r) =>
      write(
        r,
        REGISTER,
        GOOD.replace('added: RISK-001 One copy', 'added: RISK-001 Two copies'),
      ),
    'gives RISK-001 another name',
  ],
  [
    'last added that is not the id below Next id',
    (r) =>
      write(
        r,
        REGISTER,
        GOOD.replace('Next id: RISK-002', 'Next id: RISK-004'),
      ),
    'must be the id just below "Next id: RISK-004"',
  ],
  [
    'a Review date that is not in the calendar',
    (r) => set(r, 'Review', 'indefinite', '2026-02-30'),
    'Review "2026-02-30"',
  ],
  [
    'a Last reviewed date that is not in the calendar',
    (r) => set(r, 'Last reviewed', '2026-01-02', '2026-99-99'),
    'Last reviewed "2026-99-99"',
  ],
  [
    'a risk as a heading',
    (r) => write(r, REGISTER, `${GOOD}\n### RISK-001 One copy\n`),
    'a risk is a row of the one table, not a heading',
  ],
  [
    'a marker naming a missing entry',
    (r) => write(r, 'src/other.ts', `${MARK('RISK-007')}\n`),
    'marker names RISK-007, which has no entry',
  ],
  [
    'a linked path with no marker',
    (r) => write(r, CODE, 'export const store = 1;\n'),
    `Links names ${CODE}, which holds no marker for RISK-001`,
  ],
];
for (const [name, edit, message] of entryFailures)
  test(`fails: ${name}`, () => {
    const root = repo();
    edit(root);
    failsWith(docsCheck(root), message);
  });

test('a marker in any comment syntax or a test name counts; a directory or a docs path needs none', () => {
  const root = repo();
  write(root, CODE, '-- risk: RISK-001\n');
  write(root, 'deploy/job.yaml', '# risk: RISK-001\nkind: Job\n');
  write(
    root,
    'src/store.test.ts',
    "it('keeps one copy of the store (RISK-001)', () => {});\n",
  );
  set(
    root,
    'Links',
    `REQ-BRW-001, AB-1, ${CODE}`,
    `REQ-BRW-001, AB-1, ${CODE}, deploy/job.yaml, src/store.test.ts, src, docs/product/principles.md`,
  );
  passes(docsCheck(root));
});

const scored = (id, severity, probability, extra = []) =>
  entry(
    id,
    `Risk ${id}`,
    FULL.map(([k, v]) =>
      k === 'Severity'
        ? [k, String(severity)]
        : k === 'Probability'
          ? [k, `${probability} (one-off event: some chance)`]
          : k === 'Score'
            ? [
                k,
                `${severity * probability}/100 (${band(severity * probability)})`,
              ]
            : k === 'Links'
              ? [k, 'REQ-BRW-001, AB-1']
              : [k, v],
    ).concat(extra),
  );
// Every edge between two bands, from the products two numbers from 1 to 10 can make.
test('each score has its band', () => {
  for (const [score, name] of [
    [1, 'trivial'],
    [5, 'trivial'],
    [6, 'low'],
    [14, 'low'],
    [15, 'medium'],
    [28, 'medium'],
    [30, 'high'],
    [56, 'high'],
    [60, 'critical'],
    [100, 'critical'],
  ])
    assert.equal(band(score), name, String(score));
});

const ordered = (...rows) => register('RISK-009', ...rows);

test('a cell may hold an escaped bar, and wide column names count the same', () => {
  const root = repo();
  write(
    root,
    REGISTER,
    GOOD.replace('everyone with a card', 'everyone \\\\| with a card').replace(
      '| What could happen |',
      '| What&nbsp;could&nbsp;happen&nbsp;&nbsp; |',
    ),
  );
  passes(docsCheck(root));
});

test('--base: risks that were headings on the merge base keep their ids as rows', () => {
  const root = gitRepo();
  write(
    root,
    REGISTER,
    '# Risk register\n\nNext id: RISK-002 (last added: RISK-001 One copy of the store)\n\n### RISK-001 One copy of the store\n\n- Status: accepted\n',
  );
  commit(root, 'headings');
  git(root, 'tag', '-f', 'base');
  write(root, REGISTER, GOOD);
  passes(docsCheck(root, ['--base', 'base']));
});

test('entries sorted by score, equal scores by id, then security entries by id, pass', () => {
  const root = repo();
  write(
    root,
    REGISTER,
    ordered(
      scored('RISK-007', 10, 10),
      entry('RISK-001', 'One copy of the store', FULL),
      scored('RISK-005', 4, 4),
      scored('RISK-006', 8, 2),
      scored('RISK-003', 1, 1),
      entry('RISK-002', 'Security risk, details in project#12', SECURITY),
      entry(
        'RISK-004',
        'Security risk, details in project#14',
        SECURITY.map(([k, v]) => [k, k === 'Links' ? 'project#14' : v]),
      ),
    ),
  );
  passes(docsCheck(root));
});

test('fails: entries out of order, naming the entry and where it belongs', () => {
  const run = (...entries) => {
    const root = repo();
    write(root, REGISTER, ordered(...entries));
    return docsCheck(root);
  };
  const top = entry('RISK-001', 'One copy of the store', FULL);
  failsWith(
    run(scored('RISK-003', 1, 1), top),
    'RISK-001 (score 16) is out of place; move it to just before RISK-003 (score 1)',
  );
  failsWith(
    run(top, scored('RISK-006', 8, 2), scored('RISK-005', 4, 4)),
    'RISK-005 (score 16) is out of place; move it to just before RISK-006 (score 16)',
  );
  const security = (id, ticket) =>
    entry(
      id,
      `Security risk, details in project#${ticket}`,
      SECURITY.map(([k, v]) => [k, k === 'Links' ? `project#${ticket}` : v]),
    );
  failsWith(
    run(top, security('RISK-004', 14), security('RISK-003', 13)),
    'RISK-003 is out of place; move it to just before RISK-004',
  );
  failsWith(
    run(security('RISK-002', 12), top),
    'RISK-001 (score 16) is out of place; move it to just before RISK-002',
  );
});

const SECURITY = [
  ['Category', 'security'],
  ['Review', 'indefinite'],
  ['Links', 'project#12'],
  ['Status', 'open'],
  ['Raised', '2026-01-01'],
  ['Last reviewed', '2026-01-01'],
];
test('a security entry holds only its neutral fields and names its ticket', () => {
  const root = repo();
  write(
    root,
    REGISTER,
    register(
      'RISK-003',
      entry('RISK-001', 'One copy of the store', FULL),
      entry('RISK-002', 'Security risk, details in project#12', SECURITY),
    ),
  );
  passes(docsCheck(root));
});

test('fails: a security entry with a detail field, a telling title or without its ticket', () => {
  const withEntry = (title, fields) => {
    const root = repo();
    write(
      root,
      REGISTER,
      register(
        'RISK-003',
        entry('RISK-001', 'One copy of the store', FULL),
        entry('RISK-002', title, fields),
      ),
    );
    return docsCheck(root);
  };
  failsWith(
    withEntry('Security risk, details in project#12', [
      ['What could happen', 'a hole'],
      ...SECURITY,
    ]),
    '"What could happen" does not belong in a security entry',
  );
  failsWith(
    withEntry('Anyone can read captions', SECURITY),
    'a security entry\'s title is "Security risk',
  );
  failsWith(
    withEntry('Security risk, details in project#13', SECURITY),
    'Links include its ticket, project#13',
  );
});

// --- Against the merge base (pnpm docs:check --base) --------------------------------------------

test('--base: an unchanged register passes', () => {
  passes(docsCheck(gitRepo(), ['--base', 'base']));
});

test('--base: deleting an entry with its markers passes; a marker left behind fails', () => {
  const root = gitRepo();
  write(root, REGISTER, register('RISK-002'));
  failsWith(
    docsCheck(root, ['--base', 'base']),
    'marker names RISK-001, which has no entry',
  );
  write(root, CODE, 'export const store = 1;\n');
  passes(docsCheck(root, ['--base', 'base']));
});

test('--base fails: a lowered Next id, a deleted id used again', () => {
  const root = gitRepo();
  write(
    root,
    REGISTER,
    register('RISK-003', entry('RISK-001', 'One copy of the store', FULL)),
  );
  commit(root, 'raise');
  git(root, 'tag', '-f', 'base');
  write(
    root,
    REGISTER,
    register('RISK-002', entry('RISK-001', 'One copy of the store', FULL)),
  );
  failsWith(docsCheck(root, ['--base', 'base']), 'Next id never goes down');

  write(
    root,
    REGISTER,
    register(
      'RISK-003',
      entry('RISK-001', 'One copy of the store', FULL),
      entry('RISK-002', 'Again', FULL),
    ),
  );
  failsWith(
    docsCheck(root, ['--base', 'base']),
    'RISK-002 is new since the merge base but below "Next id: RISK-003"',
  );
});

test('--base fails: the whole register deleted, and any marker left behind', () => {
  const root = gitRepo();
  rmSync(join(root, REGISTER));
  const result = docsCheck(root, ['--base', 'base']);
  failsWith(result, 'the register is on the merge base but gone now');
  failsWith(result, 'marker names RISK-001, which has no entry');
});

test('--base: an entry added and deleted on one branch keeps its id used, beside one that stays', () => {
  const root = gitRepo();
  const first = entry('RISK-001', 'One copy of the store', FULL);
  const added = [scored('RISK-002', 2, 2), scored('RISK-003', 1, 1)];
  write(root, REGISTER, register('RISK-004', first, ...added));
  passes(docsCheck(root, ['--base', 'base']));
  commit(root, 'add two');
  write(root, REGISTER, read(root, REGISTER).replace(`${added[1]}\n`, ''));
  assert.match(read(root, REGISTER), /last added: RISK-003 /);
  passes(docsCheck(root, ['--base', 'base']));
});

test('two branches that take the same id conflict in git, however far apart their entries sit', () => {
  const root = gitRepo();
  const first = entry('RISK-001', 'One copy of the store', FULL);
  const main = git(root, 'branch', '--show-current').trim();
  const branch = (name, ...entries) => {
    git(root, 'checkout', '-qb', name, 'base');
    write(root, REGISTER, register('RISK-003', ...entries));
    passes(docsCheck(root, ['--base', 'base']));
    commit(root, name);
  };
  branch(
    'high',
    scored('RISK-002', 8, 4).replace('Risk RISK-002', 'Disk fills up'),
    first,
  );
  branch('low', first, scored('RISK-002', 1, 1));
  git(root, 'checkout', '-q', main);
  git(root, 'merge', '-q', 'high');
  assert.throws(() => git(root, 'merge', '-q', 'low'));
  assert.match(
    read(root, REGISTER),
    /<<<<<<<[^]*Next id: RISK-003 [^]*>>>>>>>/,
  );
});

test('--base: a review date that has passed fails a change to the marked file, until the entry is reviewed', () => {
  const root = repo();
  set(root, 'Review', 'indefinite', '2026-05-01');
  git(root, 'init', '-q');
  commit(root, 'base');
  git(root, 'tag', 'base');

  write(root, 'src/other.ts', 'export const other = 2;\n');
  passes(docsCheck(root, ['--base', 'base']));

  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 2;\n`);
  failsWith(
    docsCheck(root, ['--base', 'base']),
    'RISK-001 has been due for review since 2026-05-01',
  );
  passes(docsCheck(root, ['--base', 'base'], '2026-04-30'));

  set(
    root,
    'How addressed or why left',
    'a second copy costs more than the budget',
    'a second copy costs more than £15 a month',
  );
  failsWith(
    docsCheck(root, ['--base', 'base']),
    'RISK-001 has been due for review since 2026-05-01',
  );

  // A later Review alone does not count as a review.
  set(root, 'Review', '2026-05-01', '2027-05-01');
  failsWith(
    docsCheck(root, ['--base', 'base']),
    'RISK-001 has been due for review since 2026-05-01',
  );

  set(root, 'Last reviewed', '2026-01-02', '2026-06-01');
  passes(docsCheck(root, ['--base', 'base']));
});

test('--base: a review waiting on a ticket falls due once a merged commit closes the ticket', () => {
  const root = repo();
  set(root, 'Review', 'indefinite', 'when project#7 is done');
  git(root, 'init', '-q');
  commit(root, 'base', '2026-02-01T12:00:00Z');
  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 2;\n`);
  git(root, 'tag', 'base');
  passes(docsCheck(root, ['--base', 'base']));

  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 1;\n`);
  write(root, 'src/other.ts', 'export const other = 2;\n');
  commit(
    root,
    'Add a copy\n\nCloses He-Is-Real/project#7',
    '2026-03-01T12:00:00Z',
  );
  git(root, 'tag', '-f', 'base');
  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 2;\n`);
  failsWith(
    docsCheck(root, ['--base', 'base']),
    'RISK-001 has been due for review since 2026-03-01',
  );

  set(root, 'Last reviewed', '2026-01-02', '2026-03-02');
  passes(docsCheck(root, ['--base', 'base']));
});

// --- The pull request's description (pr-risk-line.mjs) ------------------------------------------

const riskLine = (root, description, author = 'someone') =>
  node('pr-risk-line.mjs', ['--root', root, '--base', 'base'], {
    input: description,
    extra: { PR_AUTHOR: author },
  });

test('a change to a marked file needs "Risk: … kept" or "changed" with the entry changed (RR3)', () => {
  const root = gitRepo();
  passes(riskLine(root, 'No ticket: nothing marked'));
  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 2;\n`);
  failsWith(riskLine(root, 'No ticket: x'), 'which marks RISK-001');
  failsWith(
    riskLine(root, '<!-- Risk: RISK-001 kept -->'),
    'which marks RISK-001',
  );
  passes(riskLine(root, 'No ticket: x\n\nRisk: RISK-001 kept'));
  failsWith(
    riskLine(root, 'Risk: RISK-001 changed'),
    'but RISK-001 in docs/risks/register.md is unchanged',
  );
  set(
    root,
    'How addressed or why left',
    'a second copy costs more than the budget',
    'a second copy costs more than £15 a month',
  );
  passes(riskLine(root, 'Risk: RISK-001 changed'));
  passes(riskLine(gitRepo(), '', 'renovate[bot]'));
});

test("sample markers in the scripts' own tests need no line", () => {
  const root = gitRepo();
  write(root, 'tools/scripts/tests/x.test.mjs', `${MARK('RISK-001')}\n`);
  git(root, 'add', '-A');
  passes(riskLine(root, 'No ticket: x'));
});

test('removing a marker still needs the line', () => {
  const root = gitRepo();
  write(root, CODE, 'export const store = 1;\n');
  failsWith(riskLine(root, 'No ticket: x'), 'which marks RISK-001');
});

test('closing a ticket that an open entry links needs that entry changed (RR14)', () => {
  const root = repo();
  set(
    root,
    'Links',
    `REQ-BRW-001, AB-1, ${CODE}`,
    `REQ-BRW-001, AB-1, project#7, ${CODE}`,
  );
  git(root, 'init', '-q');
  commit(root, 'base');
  git(root, 'tag', 'base');
  passes(riskLine(root, 'Closes He-Is-Real/project#8'));
  failsWith(
    riskLine(root, 'Closes He-Is-Real/project#7'),
    'closes project#7, which RISK-001',
  );
  set(root, 'Review', 'indefinite', '2027-01-01');
  passes(riskLine(root, 'Closes He-Is-Real/project#7\nRisk: RISK-001 kept'));
  write(root, REGISTER, register('RISK-002'));
  write(root, CODE, 'export const store = 1;\n');
  passes(riskLine(root, 'Closes He-Is-Real/project#7\nRisk: RISK-001 changed'));
});

// --- The hooks (risk-hook.mjs) ------------------------------------------------------------------

// A gitRepo() with its own copy of the scripts, as the monorepo has.
const hookRepo = () => {
  const root = gitRepo();
  cpSync(scripts, join(root, 'tools/scripts'), {
    recursive: true,
    filter: (src) => !src.includes('/tests'),
  });
  commit(root, 'scripts');
  return root;
};
const fileHook = (root, path) =>
  spawnSync(
    process.execPath,
    [join(root, 'tools/scripts/risk-hook.mjs'), 'file'],
    {
      encoding: 'utf8',
      env,
      input: JSON.stringify({ tool_input: { file_path: path } }),
    },
  );

test('the file hook gives the entry for a marked file, and nothing for others (RR4)', () => {
  const root = hookRepo();
  const r = fileHook(root, join(root, CODE));
  passes(r);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PostToolUse');
  assert.match(out.additionalContext, /RISK-001 One copy of the store/);
  assert.match(out.additionalContext, /Decided: AB-1/);
  assert.equal(fileHook(root, join(root, 'src/other.ts')).stdout, '');
});

test("the file hook reads this repository's register, from any of its worktrees, and no other's", () => {
  const root = hookRepo();
  const tree = join(tempFolder('risk-worktree-'), 'tree');
  git(root, 'worktree', 'add', '-q', tree);
  assert.match(fileHook(root, join(tree, CODE)).stdout, /RISK-001 One copy/);

  const other = join(gitRepo(), CODE);
  symlinkSync(other, join(root, 'src/link.ts'));
  for (const path of [other, join(root, 'src/link.ts')]) {
    const r = fileHook(root, path);
    passes(r);
    assert.equal(r.stdout, '', path);
  }
});

test('the pre-commit hook scans for secrets, then lists staged marked files with its own copy of the script', () => {
  const root = hookRepo();
  // A stand-in for gitleaks that says it ran, and fails when GITLEAKS_FAILS is set.
  const bin = tempFolder('risk-bin-');
  writeFileSync(
    join(bin, 'gitleaks'),
    '#!/usr/bin/env bash\necho "gitleaks ran" >&2\n[ -z "${GITLEAKS_FAILS:-}" ]\n',
    { mode: 0o755 },
  );
  const hookEnv = { ...gitEnv, PATH: `${bin}:${process.env.PATH}` };
  const run = (command, args, extra = {}) =>
    spawnSync(command, args, {
      encoding: 'utf8',
      cwd: root,
      env: { ...hookEnv, ...extra },
    });
  passes(run('bash', [join(root, 'tools/scripts/install-hooks.sh')]));

  // The branch's copy changes; the installed one is what runs.
  write(root, 'tools/scripts/risk-hook.mjs', "console.error('branch copy');\n");
  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 2;\n`);
  git(root, 'add', '-A');
  const args = ['-c', 'commit.gpgsign=false', 'commit', '-m', 'change'];
  const refused = run('git', args, { GITLEAKS_FAILS: '1' });
  assert.notEqual(refused.status, 0);
  assert.doesNotMatch(refused.stderr, /RISK-001/);

  const r = run('git', args);
  passes(r);
  assert.match(
    r.stderr,
    /gitleaks ran[^]*src\/store\.ts:\nRISK-001 One copy of the store/,
  );
  assert.doesNotMatch(r.stderr, /branch copy/);
});
