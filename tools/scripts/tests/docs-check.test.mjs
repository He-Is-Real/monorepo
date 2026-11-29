// tools/scripts/docs-check.mjs (`pnpm docs:check`): the shape of the rule files under docs/, their
// ids and tags, the decision register, sizes and banned words. The good fixture passes; each case
// below breaks one check in a copy of it and expects that check's message.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../docs-check.mjs', import.meta.url));
const good = fileURLToPath(
  new URL('./fixtures/docs-check/good', import.meta.url),
);
const repo = fileURLToPath(new URL('../../..', import.meta.url));

// Without GITHUB_STEP_SUMMARY, so runs in CI add nothing to the run's summary page.
const env = { ...process.env };
delete env.GITHUB_STEP_SUMMARY;
const run = (root, args = []) =>
  spawnSync(process.execPath, [script, '--root', root, ...args], {
    encoding: 'utf8',
    env,
  });

// A copy of the good fixture, changed by `edit(root)`, checked, then removed.
const check = (edit, args) => {
  const root = mkdtempSync(join(tmpdir(), 'docs-check-'));
  try {
    cpSync(good, root, { recursive: true });
    edit(root);
    return run(root, args);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const replace = (file, from, to) => (root) => {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  assert.ok(text.includes(from), `${file} has no "${from}"`);
  writeFileSync(path, text.replace(from, to));
};
const BROWSE = 'docs/product/behaviour/browse.md';
const RULE1 =
  '- **REQ-BRW-001** A story card shows a "NEW" badge for 7 days after the story is published. [AB-1]';

test('the good fixture passes', () => {
  const r = run(good);
  assert.equal(r.status, 0, r.stderr);
});

test('the repository itself passes', () => {
  const r = run(repo);
  assert.equal(r.status, 0, r.stderr);
});

const failures = [
  [
    'a rule line without a tag',
    replace(BROWSE, 'published. [AB-1]', 'published.'),
    'rule line must be',
  ],
  [
    'a malformed id',
    replace(BROWSE, '**REQ-BRW-001**', '**REQ-BROWSE-1**'),
    'rule line must be',
  ],
  [
    'a rule over 50 words',
    replace(
      BROWSE,
      'published. [AB-1]',
      `published ${'and then very much more '.repeat(10)}today. [AB-1]`,
    ),
    'REQ-BRW-001: 66 words, limit 50; split it',
  ],
  [
    'a rule of three sentences',
    replace(
      BROWSE,
      'published. [AB-1]',
      'published. It is red. It is round. [AB-1]',
    ),
    'REQ-BRW-001: 3 sentences, limit 2; split it',
  ],
  [
    'a rule broken over two lines',
    replace(
      BROWSE,
      'after the story is published.',
      'after the story\n  is published.',
    ),
    'on one line, id REQ-<AREA>-<NNN>',
  ],
  [
    'an extra line under a rule',
    replace(BROWSE, '  Why: people', '  and more text\n  Why: people'),
    'REQ-BRW-001: a rule is one physical line',
  ],
  [
    'a long Why:',
    replace(
      BROWSE,
      'Why: people come back to see what is new.',
      `Why: ${'people come back '.repeat(9)}to see.`,
    ),
    'REQ-BRW-001: Why: is 29 words, limit 25',
  ],
  [
    'a duplicate id',
    replace(BROWSE, '**REQ-BRW-002**', '**REQ-BRW-001**'),
    'duplicate id REQ-BRW-001',
  ],
  [
    'an id at or above Next id',
    replace(BROWSE, 'Next id: REQ-BRW-003', 'Next id: REQ-BRW-002'),
    'REQ-BRW-002 is at or above "Next id: REQ-BRW-002"',
  ],
  [
    'a rule file without Next id',
    replace('docs/system/logging.md', 'Next id: REQ-LOG-001', ''),
    'no "Next id:" line in the first 10 lines',
  ],
  [
    'a tag with no register row',
    replace(BROWSE, 'published. [AB-1]', 'published. [AB-9]'),
    'REQ-BRW-001: tag [AB-9] has no row in docs/decisions/register.md',
  ],
  [
    'a register "Now at" naming a missing id',
    replace('docs/decisions/register.md', '| WORK-001 ', '| WORK-009 '),
    'AB-2: "Now at" names WORK-009, which no rule file has',
  ],
  [
    'a register "Now at" naming a missing file',
    replace(
      'docs/decisions/register.md',
      'docs/product/principles.md',
      'docs/product/gone.md',
    ),
    'J-2026-01-01: "Now at" names docs/product/gone.md, which is neither a known id nor an existing path',
  ],
  [
    'a register row with an unknown status',
    replace('docs/decisions/register.md', '| withdrawn |', '| dropped   |'),
    'AB-3: status "dropped" is not one of',
  ],
  [
    'a duplicate register id',
    replace('docs/decisions/register.md', '| AB-3 ', '| AB-2 '),
    'duplicate register id AB-2',
  ],
  [
    'a principle without Applies:',
    replace(
      'docs/product/principles.md',
      'Applies: home, browse, admin tools and mockups.\n',
      '',
    ),
    'PRIN-01: no Applies: line',
  ],
  [
    'a direction line without a tag',
    (root) =>
      writeFileSync(
        join(root, 'docs/system/direction.md'),
        '# Direction\n\nNext id: REQ-DIR-002\n\n- **REQ-DIR-001** Every service writes one wide event per request.\n',
      ),
    'docs/system/direction.md:5: rule line must be "- **<id>** <text> [<tag>]"',
  ],
  [
    'a tag with no register row outside the behaviour files',
    replace(
      'docs/process/working-agreements.md',
      'into it. [AB-2]',
      'into it. [AB-8]',
    ),
    'WORK-001: tag [AB-8] has no row in docs/decisions/register.md',
  ],
  [
    'a principle position over 40 words',
    replace(
      'docs/product/principles.md',
      'Never feature',
      `${'and so on '.repeat(14)}never feature`,
    ),
    'PRIN-01: position is 53 words, limit 40',
  ],
  [
    'a section over 60 lines',
    (root) =>
      appendFileSync(
        join(root, 'docs/system/logging.md'),
        `\n## Long\n\n${'Text.\n'.repeat(60)}`,
      ),
    'section "Long" is 62 lines, limit 60; split it',
  ],
  [
    'a rule file over 300 lines',
    (root) =>
      appendFileSync(
        join(root, 'docs/system/logging.md'),
        Array.from(
          { length: 6 },
          (_, i) => `\n## S${i}\n${'Text.\n'.repeat(50)}`,
        ).join(''),
      ),
    'lines, limit 300; split the file',
  ],
  [
    'a long file without a contents list',
    (root) =>
      appendFileSync(
        join(root, 'docs/system/logging.md'),
        Array.from(
          { length: 3 },
          (_, i) => `\n## S${i}\n${'Text.\n'.repeat(40)}`,
        ).join(''),
      ),
    'add a contents list near the top',
  ],
  [
    'a date in a rule',
    replace(BROWSE, 'published. [AB-1]', 'published on 2026-11-04. [AB-1]'),
    'banned "2026-11-04"',
  ],
  [
    'a written date in a rule',
    replace(BROWSE, 'published. [AB-1]', 'published since 4 Nov 2026. [AB-1]'),
    'banned "4 Nov 2026"',
  ],
  [
    'a name in a rule',
    replace(BROWSE, 'A story card', 'Joel says a story card'),
    'banned "Joel"',
  ],
  [
    'a pull request number',
    replace(BROWSE, 'published. [AB-1]', 'published (#123). [AB-1]'),
    'banned "#123"',
  ],
  [
    'a history word',
    replace(
      BROWSE,
      'A story card shows',
      'A story card no longer hides and shows',
    ),
    'banned "no longer"',
  ],
  [
    'a soft word',
    replace(BROWSE, 'A story card shows', 'A story card should show'),
    'banned "should"',
  ],
  [
    'a history word in a glossary sentence (not its Not: part)',
    replace(
      'docs/product/glossary.md',
      'a staff member who',
      'a staff member who previously',
    ),
    'banned "previously"',
  ],
  [
    'a principle position longer than 40 words over several lines',
    replace(
      'docs/product/principles.md',
      'Never feature',
      `${'and so on, '.repeat(7)}\n${'and so on, '.repeat(7)}\nnever feature`,
    ),
    'PRIN-01: position is 53 words, limit 40',
  ],
  [
    'a principle with a second Why:',
    replace(
      'docs/product/principles.md',
      'Applies:',
      'Why: and a second reason.\nApplies:',
    ),
    'PRIN-01: a second Why: line',
  ],
  [
    'a principle with a line that is none of its parts',
    replace(
      'docs/product/principles.md',
      'Applies:',
      'A stray sentence.\nApplies:',
    ),
    'PRIN-01: a principle is a position, then Why:',
  ],
  [
    'a rule with two tags',
    replace(BROWSE, 'published. [AB-1]', 'published [AB-2]. [AB-1]'),
    'REQ-BRW-001: a rule has exactly one [tag]',
  ],
  [
    'a register "Now at" naming an unknown id',
    replace('docs/decisions/register.md', '| WORK-001 ', '| WORK-9999'),
    'AB-2: "Now at" names WORK-9999, which is neither a known id nor an existing path',
  ],
  [
    'a register "Now at" naming a word that is no id or path',
    replace('docs/decisions/register.md', '| WORK-001 ', '| MISSINGFILE'),
    'AB-2: "Now at" names MISSINGFILE, which is neither a known id nor an existing path',
  ],
  [
    'a link to a decision doc in a reference file',
    (root) =>
      writeFileSync(
        join(root, 'docs/process/notes.md'),
        '# Notes\n\nSee [the doc](../../context/research/logging.html).\n',
      ),
    'links to a decision doc',
  ],
];

for (const [name, edit, message] of failures) {
  test(`fails on ${name}`, () => {
    const r = check(edit);
    assert.equal(r.status, 1, `expected failure; stdout: ${r.stdout}`);
    assert.ok(
      r.stderr.includes(message),
      `expected "${message}" in:\n${r.stderr}`,
    );
  });
}

test('quotes and code are exempt from banned words', () => {
  const r = check(
    replace(
      BROWSE,
      'published. [AB-1]',
      'published; it reads "should we?" and `TBD`. [AB-1]',
    ),
  );
  assert.equal(r.status, 0, r.stderr);
});

test('fenced code blocks and longer code spans are exempt from banned words', () => {
  const r = check(
    replace(
      BROWSE,
      'published. [AB-1]',
      'published; it reads ``should `we` do it?`` here. [AB-1]\n\n```text\nWe should, usually, as of 2026-11-04.\n```',
    ),
  );
  assert.equal(r.status, 0, r.stderr);
});

test('a fence opens only on a real opener and closes only on a bare fence', () => {
  // ```javascript inside an open block is content, not its end.
  const inside = check(
    replace(
      BROWSE,
      'published. [AB-1]',
      'published. [AB-1]\n\n```text\n```javascript\nWe should.\n```',
    ),
  );
  assert.equal(inside.status, 0, inside.stderr);
  // ```x``` is inline code, so the next line is still checked.
  const inline = check(
    replace(
      BROWSE,
      'published. [AB-1]',
      'published. [AB-1]\n\n```x```\nWe should.',
    ),
  );
  assert.equal(inline.status, 1, inline.stdout);
  assert.ok(inline.stderr.includes('banned "should"'), inline.stderr);
});

test('a reference-style link in a rule is not a second tag', () => {
  const r = check(
    replace(
      BROWSE,
      'published. [AB-1]',
      'published, see [the glossary][gl]. [AB-1]',
    ),
  );
  assert.equal(r.status, 0, r.stderr);
});

test('files with CRLF line endings pass', () => {
  const r = check((root) => {
    const walk = (dir) =>
      readdirSync(dir, { withFileTypes: true }).forEach((e) => {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else writeFileSync(p, readFileSync(p, 'utf8').replace(/\n/g, '\r\n'));
      });
    walk(root);
  });
  assert.equal(r.status, 0, r.stderr);
});

test('tags are optional outside the behaviour files and the direction page', () => {
  const r = check((root) => {
    replace(
      'docs/process/working-agreements.md',
      'into it. [AB-2]',
      'into it.',
    )(root);
    replace('docs/product/principles.md', '\n[J-2026-01-01]', '')(root);
    replace('docs/decisions/register.md', 'WORK-001', 'removed')(root);
    replace('docs/decisions/register.md', 'PRIN-01, ', '')(root);
  });
  assert.equal(r.status, 0, r.stderr);
});

test('a root AGENTS.md over 150 lines only warns', () => {
  const r = check((root) =>
    appendFileSync(join(root, 'AGENTS.md'), 'Line.\n'.repeat(160)),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /warning: AGENTS\.md: 16\d lines, limit 150/);
});

test('a folder AGENTS.md over 300 lines only warns', () => {
  const r = check((root) => {
    mkdirSync(join(root, 'apps/web'), { recursive: true });
    writeFileSync(join(root, 'apps/web/AGENTS.md'), 'Line.\n'.repeat(310));
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /warning: apps\/web\/AGENTS\.md: 310 lines, limit 300/,
  );
});

// --base: the rules a branch changes, compared with its merge base.
const git = (root, ...args) => {
  const r = spawnSync(
    'git',
    [
      '-c',
      'user.email=docs-check@example.com',
      '-c',
      'user.name=docs-check',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
};
const withBranch = (edit) =>
  check(
    (root) => {
      git(root, 'init', '-q', '-b', 'main');
      git(root, 'add', '-A');
      git(root, 'commit', '-qm', 'base');
      git(root, 'checkout', '-qb', 'change');
      edit(root);
      git(root, 'commit', '-qam', 'change');
    },
    ['--base', 'main'],
  );

test('--base: a wording fix that keeps its tag passes', () => {
  const r = withBranch(
    replace(BROWSE, RULE1, RULE1.replace('A story card', 'Each story card')),
  );
  assert.equal(r.status, 0, r.stderr);
});

test('--base: a changed rule citing a withdrawn decision fails', () => {
  const r = withBranch(
    replace(
      BROWSE,
      RULE1,
      RULE1.replace('7 days', '8 days').replace('[AB-1]', '[AB-3]'),
    ),
  );
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes('REQ-BRW-001 changed: its tag [AB-3] is withdrawn'),
    r.stderr,
  );
});

test('--base: a new tag needs its register row in the same change', () => {
  const r = withBranch(
    replace(BROWSE, RULE1, RULE1.replace('[AB-1]', '[AB-7]')),
  );
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes(
      'REQ-BRW-001 changed: its tag [AB-7] has no register row',
    ),
    r.stderr,
  );
});

test('--base: a change that only deletes a principle line counts as a change', () => {
  const r = withBranch((root) => {
    replace(
      'docs/product/principles.md',
      'Applies: home',
      'Except: an admin preview.\nApplies: home',
    )(root);
    replace(
      'docs/decisions/register.md',
      "| J-2026-01-01 | 2026-01-01 | Nobody's story is featured                 | PRIN-01, docs/product/principles.md | in force  |",
      "| J-2026-01-01 | 2026-01-01 | Nobody's story is featured                 | PRIN-01, docs/product/principles.md | withdrawn |",
    )(root);
    git(root, 'commit', '-qam', 'base with Except');
    git(root, 'branch', '-f', 'main');
    replace(
      'docs/product/principles.md',
      'Except: an admin preview.\n',
      '',
    )(root);
  });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes('PRIN-01 changed: its tag [J-2026-01-01] is withdrawn'),
    r.stderr,
  );
});

test('--base: a fenced example of a rule is never the block compared', () => {
  const r = withBranch((root) => {
    replace(
      BROWSE,
      RULE1,
      `\`\`\`markdown\n${RULE1}\n\`\`\`\n\n${RULE1}`,
    )(root);
    git(root, 'commit', '-qam', 'base with an example');
    git(root, 'branch', '-f', 'main');
    replace(
      BROWSE,
      `\`\`\`\n\n${RULE1}`,
      `\`\`\`\n\n${RULE1.replace('7 days', '8 days').replace('[AB-1]', '[AB-3]')}`,
    )(root);
  });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes('REQ-BRW-001 changed: its tag [AB-3] is withdrawn'),
    r.stderr,
  );
});

// --base: ids never go down or come back.
test('--base: lowering "Next id:" fails', () => {
  const r = withBranch(
    replace(BROWSE, 'Next id: REQ-BRW-003', 'Next id: REQ-BRW-002'),
  );
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes(
      '"Next id: REQ-BRW-002" is lower than "Next id: REQ-BRW-003" on the merge base; Next id never goes down',
    ),
    r.stderr,
  );
});

test('--base: a removed id used again fails', () => {
  const r = withBranch((root) => {
    replace(
      BROWSE,
      `${RULE1}\n  Why: people come back to see what is new.\n`,
      '',
    )(root);
    git(root, 'commit', '-qam', 'base without REQ-BRW-001');
    git(root, 'branch', '-f', 'main');
    replace(
      BROWSE,
      '## Cards\n',
      `## Cards\n\n${RULE1.replace('7 days', '5 days')}\n`,
    )(root);
  });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes(
      'REQ-BRW-001 is new since the merge base but below "Next id: REQ-BRW-003" there',
    ),
    r.stderr,
  );
});

test('--base: a new id below the base "Next id:" fails', () => {
  const r = withBranch((root) => {
    replace(
      BROWSE,
      `${RULE1}\n  Why: people come back to see what is new.\n`,
      '',
    )(root);
    git(root, 'commit', '-qam', 'base without REQ-BRW-001');
    git(root, 'branch', '-f', 'main');
    replace(BROWSE, 'Next id: REQ-BRW-003', 'Next id: REQ-BRW-004')(root);
    replace(
      BROWSE,
      '## Cards\n',
      `## Cards\n\n${RULE1.replace('REQ-BRW-001', 'REQ-BRW-000')}\n`,
    )(root);
  });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes('REQ-BRW-000 is new since the merge base but below'),
    r.stderr,
  );
});

test('--base: a new id from "Next id:" and a new rule file pass', () => {
  const r = withBranch((root) => {
    replace(BROWSE, 'Next id: REQ-BRW-003', 'Next id: REQ-BRW-004')(root);
    replace(
      BROWSE,
      '## Cards\n',
      `## Cards\n\n${RULE1.replace('REQ-BRW-001', 'REQ-BRW-003')}\n`,
    )(root);
    writeFileSync(
      join(root, 'docs/product/behaviour/look.md'),
      `# Look\n\nWho: everyone.\nNext id: REQ-LOOK-002\n\n${RULE1.replace('REQ-BRW-001', 'REQ-LOOK-001')}\n`,
    );
    writeTest(
      "test('a new card shows its badge (REQ-BRW-003, REQ-LOOK-001)', () => {});",
    )(root);
    git(root, 'add', '-A');
  });
  assert.equal(r.status, 0, r.stderr);
});

test('--base: deleting a register row fails', () => {
  const r = withBranch(
    replace(
      'docs/decisions/register.md',
      '| AB-3         | 2026-01-03 | An old way of showing cards, later dropped | removed                             | withdrawn | cards.html                  |\n',
      '',
    ),
  );
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes(
      'register row AB-3 is on the merge base but gone now; rows are never deleted',
    ),
    r.stderr,
  );
});

test('--base: a second file with the same prefix cannot hide a lowered "Next id:"', () => {
  const r = withBranch((root) => {
    replace(BROWSE, 'Next id: REQ-BRW-003', 'Next id: REQ-BRW-100')(root);
    git(root, 'commit', '-qam', 'base at REQ-BRW-100');
    git(root, 'branch', '-f', 'main');
    replace(BROWSE, 'Next id: REQ-BRW-100', 'Next id: REQ-BRW-003')(root);
    writeFileSync(
      join(root, 'docs/product/behaviour/z-extra.md'),
      '# Extra\n\nWho: everyone.\nNext id: REQ-BRW-100\n',
    );
    git(root, 'add', '-A');
  });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes(
      `${BROWSE}: "Next id: REQ-BRW-003" is lower than "Next id: REQ-BRW-100" on the merge base`,
    ),
    r.stderr,
  );
});

// Tests and the behaviours they prove (test-links.mjs, run by docs:check).
const writeTest = (body) => (root) => {
  mkdirSync(join(root, 'apps/web/e2e'), { recursive: true });
  writeFileSync(join(root, 'apps/web/e2e/cards.e2e.ts'), `${body}\n`);
};

test('tests naming known behaviours, in groups and tables, pass', () => {
  const r = check(
    writeTest(
      [
        "test.describe('cards (REQ-BRW-001)', () => {",
        "  test('a new card shows its badge', () => {});",
        "  it.each([1, 7])('day %i still shows it', () => {});",
        '});',
      ].join('\n'),
    ),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /BRW {3}2 {6}1 {7}2/);
});

test('a test naming an unknown behaviour id fails', () => {
  const r = check(writeTest("test('a badge (REQ-BRW-999)', () => {});"));
  assert.equal(r.status, 1, r.stdout);
  assert.ok(r.stderr.includes('REQ-BRW-999 is no behaviour id'), r.stderr);
});

test('two tests with one name in a file fail', () => {
  const r = check(
    writeTest("test('a badge', () => {});\ntest('a badge', () => {});"),
  );
  assert.equal(r.status, 1, r.stdout);
  assert.ok(r.stderr.includes('two tests with the id'), r.stderr);
});

test('--base: a new behaviour line that no test names fails', () => {
  const r = withBranch((root) => {
    replace(BROWSE, 'Next id: REQ-BRW-003', 'Next id: REQ-BRW-004')(root);
    replace(
      BROWSE,
      '## Cards\n',
      `## Cards\n\n${RULE1.replace('REQ-BRW-001', 'REQ-BRW-003')}\n`,
    )(root);
  });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(
    r.stderr.includes(
      'REQ-BRW-003 is a new behaviour line and no test names it',
    ),
    r.stderr,
  );
});
