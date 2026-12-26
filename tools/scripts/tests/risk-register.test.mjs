// The risk register's checks: its entries and markers (docs-check.mjs, docs-check/risks.mjs), the
// --base checks (ids and due reviews, docs-check/since-base.mjs), the pull-request description lines
// (pr-risk-line.mjs), the owner's approval (risk-approval.mjs) and the hooks (risk-hook.mjs). Each test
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
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const scripts = fileURLToPath(new URL('..', import.meta.url));
const good = fileURLToPath(
  new URL('./fixtures/docs-check/good', import.meta.url),
);
const REGISTER = 'docs/risks/register.md';
const CODE = 'src/store.ts';
// Split so this file holds no marker itself.
const MARK = (id) => `// risk${': '}${id}`;

const entry = (id, title, fields) =>
  [
    `### ${id} ${title}`,
    '',
    ...fields.map(([k, v]) => `- ${k}: ${v}`),
    '',
  ].join('\n');
const FULL = [
  [
    'What could happen',
    'because the store keeps one copy, a lost disk loses every card',
  ],
  ['Who it affects', 'everyone with a card'],
  ['Category', 'data loss'],
  ['Severity', '4'],
  ['Probability', '2 (one-off event: 1% to 10% in 12 months)'],
  ['Score', '8 (medium)'],
  ['Treatment', 'accept'],
  ['How addressed or why left', 'a second copy costs more than the budget'],
  ['Decided', 'AB-1'],
  ['Review', 'indefinite'],
  ['Links', `REQ-BRW-001, AB-1, ${CODE}`],
  ['Status', 'accepted'],
  ['Raised', '2026-01-01'],
  ['Last reviewed', '2026-01-02'],
];
// Entries go under "## Risks" or "## Security risks" by their Category.
const SECTION = (text) =>
  /- Category: security/.test(text) ? 'Security risks' : 'Risks';
const register = (next, ...entries) => {
  const last = `RISK-${String(Number(next.slice(-3)) - 1).padStart(3, '0')}`;
  const title =
    entries.join('\n').match(new RegExp(`^### ${last} (.*)$`, 'm'))?.[1] ??
    'A deleted risk';
  return [
    '# Risk register',
    '',
    `Next id: ${next} (last added: ${last} ${title})`,
    '',
    ...['Risks', 'Security risks'].flatMap((name) => [
      `## ${name}`,
      '',
      ...entries.filter((e) => SECTION(e) === name),
    ]),
  ].join('\n');
};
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
const set = (root, field, from, to, file = REGISTER) => {
  const text = read(root, file);
  const old = `- ${field}: ${from}`;
  assert.ok(text.includes(old), `${file} has no "${old}"`);
  write(root, file, text.replace(old, to === null ? '' : `- ${field}: ${to}`));
};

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
  [
    'a missing field',
    (r) => set(r, 'Severity', '4', null),
    'missing "Severity:"',
  ],
  [
    'fields out of order',
    (r) => {
      set(r, 'Category', 'data loss', null);
      set(r, 'Status', 'accepted', 'accepted\n- Category: data loss');
    },
    'fields out of order',
  ],
  [
    'an unknown field',
    (r) => set(r, 'Status', 'accepted', 'accepted\n- Owner: someone'),
    'unknown field "Owner:"',
  ],
  [
    'a category not on the list',
    (r) => set(r, 'Category', 'data loss', 'weather'),
    'Category "weather"',
  ],
  [
    'a severity out of range',
    (r) => set(r, 'Severity', '4', '6'),
    'Severity "6"',
  ],
  [
    'a probability without its reading',
    (r) =>
      set(r, 'Probability', '2 (one-off event: 1% to 10% in 12 months)', '2'),
    'Probability must be',
  ],
  [
    'a probability with an unknown reading',
    (r) =>
      set(
        r,
        'Probability',
        '2 (one-off event: 1% to 10% in 12 months)',
        '2 (gut feeling: rare)',
      ),
    'Probability must be',
  ],
  [
    'a score that is not the product',
    (r) => set(r, 'Score', '8 (medium)', '9 (medium)'),
    'is not Severity × Probability',
  ],
  [
    'a score in the wrong band',
    (r) => set(r, 'Score', '8 (medium)', '8 (high)'),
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
    'gives RISK-001 another title',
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
    'a heading that is not a risk',
    (r) => write(r, REGISTER, `${GOOD}\n### Notes\n`),
    'a "###" heading is a risk',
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
                `${severity * probability} (${severity * probability >= 10 ? 'high' : severity * probability >= 5 ? 'medium' : 'low'})`,
              ]
            : k === 'Links'
              ? [k, 'REQ-BRW-001, AB-1']
              : [k, v],
    ).concat(extra),
  );
const ordered = (...entries) =>
  [
    '# Risk register',
    '',
    'Next id: RISK-009 (last added: RISK-008 A deleted risk)',
    '',
    ...entries,
  ].join('\n');

test('entries sorted by score, equal scores by id, then security entries by id, pass', () => {
  const root = repo();
  write(
    root,
    REGISTER,
    ordered(
      '## Risks\n',
      entry('RISK-001', 'One copy of the store', FULL),
      scored('RISK-005', 2, 4),
      scored('RISK-006', 4, 2),
      scored('RISK-003', 1, 1),
      '## Security risks\n',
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
    run('## Risks\n', scored('RISK-003', 1, 1), top),
    'RISK-001 (score 8) is out of place; move it to just before RISK-003 (score 1)',
  );
  failsWith(
    run('## Risks\n', top, scored('RISK-006', 4, 2), scored('RISK-005', 2, 4)),
    'RISK-005 (score 8) is out of place; move it to just before RISK-006 (score 8)',
  );
  failsWith(
    run(
      '## Risks\n',
      top,
      entry('RISK-002', 'Security risk, details in project#12', SECURITY),
    ),
    'RISK-002 is under "## Risks"; it belongs under "## Security risks"',
  );
  const security = (id, ticket) =>
    entry(
      id,
      `Security risk, details in project#${ticket}`,
      SECURITY.map(([k, v]) => [k, k === 'Links' ? `project#${ticket}` : v]),
    );
  failsWith(
    run(
      '## Risks\n',
      top,
      '## Security risks\n',
      security('RISK-004', 14),
      security('RISK-003', 13),
    ),
    'RISK-003 is out of place; move it to just before RISK-004',
  );
  failsWith(
    run('## Security risks\n', '## Risks\n', top),
    '"## Risks" is out of order',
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
    '"What could happen:" does not belong in a security entry',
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
  write(root, REGISTER, read(root, REGISTER).replace(added[1], ''));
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
    scored('RISK-002', 4, 4).replace('Risk RISK-002', 'Disk fills up'),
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

// --- The owner's approval (risk-approval.mjs) ---------------------------------------------------

const HEAD = 'a'.repeat(40);
const approval = (root, reviews, description = 'No ticket: x') => {
  const file = join(root, '..', `${root.split('/').at(-1)}-reviews.jsonl`);
  const text = join(root, '..', `${root.split('/').at(-1)}-description.md`);
  writeFileSync(file, reviews.map((r) => JSON.stringify(r)).join('\n'));
  writeFileSync(text, description);
  try {
    return node('risk-approval.mjs', [
      '--root',
      root,
      '--base',
      'base',
      '--head',
      HEAD,
      '--reviews',
      file,
      '--description',
      text,
    ]);
  } finally {
    rmSync(file, { force: true });
    rmSync(text, { force: true });
  }
};
const owner = (state, commit_id = HEAD) => ({
  login: 'Stegi56',
  state,
  commit_id,
});

test('a new entry waits for the owner to approve the head commit (RR13, PRIN-17)', () => {
  const root = gitRepo();
  passes(approval(root, []));
  write(
    root,
    REGISTER,
    register(
      'RISK-003',
      entry('RISK-001', 'One copy of the store', FULL),
      entry('RISK-002', 'Security risk, details in project#12', SECURITY),
    ),
  );
  failsWith(approval(root, []), 'RISK-002 is a new entry');
  failsWith(
    approval(root, [{ ...owner('APPROVED'), login: 'someone' }]),
    'RISK-002 is a new entry',
  );
  failsWith(
    approval(root, [owner('APPROVED', 'b'.repeat(40))]),
    'approved an earlier commit',
  );
  failsWith(
    approval(root, [owner('APPROVED'), owner('CHANGES_REQUESTED')]),
    'RISK-002 is a new entry',
  );
  passes(
    approval(root, [
      owner('CHANGES_REQUESTED'),
      owner('APPROVED'),
      owner('COMMENTED'),
    ]),
  );
});

test("an accepted entry's words, scores and review need the owner; its Links do not", () => {
  let root = gitRepo();
  set(
    root,
    'Links',
    `REQ-BRW-001, AB-1, ${CODE}`,
    `REQ-BRW-001, AB-1, project#4, ${CODE}`,
  );
  passes(approval(root, []));
  set(root, 'Severity', '4', '2');
  set(root, 'Score', '8 (medium)', '4 (low)');
  failsWith(
    approval(root, []),
    'RISK-001 is accepted and its Severity, Score changed',
  );

  root = repo();
  set(root, 'Treatment', 'accept', 'share');
  set(root, 'Status', 'accepted', 'open');
  git(root, 'init', '-q');
  commit(root, 'base');
  git(root, 'tag', 'base');
  set(root, 'Review', 'indefinite', '2027-01-01');
  passes(approval(root, []));
  set(root, 'Last reviewed', '2026-01-02', '2026-06-01');
  failsWith(approval(root, []), 'RISK-001 says the owner reviewed it');
  set(root, 'Last reviewed', '2026-06-01', '2026-01-02');
  set(root, 'Treatment', 'share', 'accept');
  set(root, 'Status', 'open', 'accepted');
  failsWith(approval(root, []), 'RISK-001 now accepts the risk');
});

test('deleting an accepted entry needs the owner; another entry needs a Closes line for its ticket or the owner', () => {
  let root = gitRepo();
  write(root, REGISTER, register('RISK-002'));
  write(root, CODE, 'export const store = 1;\n');
  failsWith(
    approval(root, []),
    'RISK-001 is accepted and this pull request deletes it',
  );
  passes(approval(root, [owner('APPROVED')]));

  root = repo();
  set(root, 'Treatment', 'accept', 'reduce');
  set(root, 'Status', 'accepted', 'treating');
  set(
    root,
    'Links',
    `REQ-BRW-001, AB-1, ${CODE}`,
    `REQ-BRW-001, project#7, ${CODE}`,
  );
  git(root, 'init', '-q');
  commit(root, 'base');
  git(root, 'tag', 'base');
  write(root, REGISTER, register('RISK-002'));
  write(root, CODE, 'export const store = 1;\n');
  failsWith(
    approval(root, []),
    'RISK-001 is deleted, and the description closes no ticket it links',
  );
  failsWith(
    approval(root, [], 'Closes He-Is-Real/project#8'),
    'RISK-001 is deleted',
  );
  passes(approval(root, [], 'Closes He-Is-Real/project#7'));
  passes(approval(root, [owner('APPROVED')]));
});

// --- The hooks (risk-hook.mjs) ------------------------------------------------------------------

test('the file hook gives the entry for a marked file, and nothing for others (RR4)', () => {
  const root = gitRepo();
  const hook = (file) =>
    node('risk-hook.mjs', ['file'], {
      input: JSON.stringify({ tool_input: { file_path: join(root, file) } }),
    });
  const r = hook(CODE);
  passes(r);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PostToolUse');
  assert.match(out.additionalContext, /RISK-001 One copy of the store/);
  assert.match(out.additionalContext, /Decided: AB-1/);
  assert.equal(hook('src/other.ts').stdout, '');
});

test('the bug-ticket hook reminds the agent only for a bug ticket (RR14)', () => {
  const hook = (command) =>
    node('risk-hook.mjs', ['bug-ticket'], {
      input: JSON.stringify({ tool_input: { command } }),
    });
  for (const command of [
    'gh issue create -R He-Is-Real/project --label bug --title x',
    'gh issue create --title x -l bug',
    'gh issue create --label "security,bug" --title x',
  ])
    assert.match(hook(command).stdout, /risk register/, command);
  for (const command of [
    'gh issue create --label feature --title x',
    'gh issue list --label bug',
  ])
    assert.equal(hook(command).stdout, '', command);
});

test('the pre-commit hook lists staged marked files and never blocks', () => {
  const root = gitRepo();
  // The hook reads the register of the checkout it sits in, so run a copy of the scripts there.
  cpSync(scripts, join(root, 'tools/scripts'), {
    recursive: true,
    filter: (src) => !src.includes('/tests'),
  });
  write(root, CODE, `${MARK('RISK-001')}\nexport const store = 2;\n`);
  git(root, 'add', CODE);
  const r = spawnSync(
    process.execPath,
    [join(root, 'tools/scripts/risk-hook.mjs'), 'staged'],
    {
      encoding: 'utf8',
      cwd: root,
      env,
    },
  );
  passes(r);
  assert.match(r.stderr, /src\/store\.ts:\nRISK-001 One copy of the store/);
});
