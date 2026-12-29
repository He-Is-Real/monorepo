// tools/scripts/pr-bugs-line.mjs: which pull request descriptions pass.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../pr-bugs-line.mjs', import.meta.url));
const template = readFileSync(
  new URL('../../../.github/pull_request_template.md', import.meta.url),
  'utf8',
);

const LABEL = 'Claude Code Opus 5.6 (thinking) on behalf of A Developer';
const TOOL_LINE =
  '🤖 Generated with [Claude Code](https://claude.com/claude-code)';

const passes = (body, author = 'someone') =>
  spawnSync(process.execPath, [script], {
    input: body,
    encoding: 'utf8',
    env: { ...process.env, PR_AUTHOR: author },
  }).status === 0;

test('an agent says "none" or gives the ticket numbers', () => {
  for (const answer of ['none', 'None.', '231', '231, 240', '231, 240 and 7'])
    for (const signature of [LABEL, TOOL_LINE])
      assert.ok(
        passes(
          `What changed.\r\n\r\nBugs found and not fixed: ${answer}\r\n\r\n${signature}`,
        ),
        `${answer} / ${signature}`,
      );
});

test('an agent without a finished line fails', () => {
  for (const line of [
    '',
    'Bugs found and not fixed:',
    'Bugs found and not fixed: none that matter',
    'Bugs found and not fixed: the menu flickers',
    'Bugs found and not fixed: <numbers>',
    'It says Bugs found and not fixed: none in a sentence',
    '<!-- Bugs found and not fixed: none -->',
    '```\nBugs found and not fixed: none\n```',
    '~~~\nBugs found and not fixed: none\n~~~',
    'Bugs found and not fixed: none\nBugs found and not fixed: 231',
  ])
    assert.ok(!passes(`${line}\n\n${LABEL}`), JSON.stringify(line));
});

test('a form GitHub would read as an order to close the ticket fails', () => {
  for (const ticket of [
    '#231',
    'He-Is-Real/project#231',
    'https://github.com/He-Is-Real/project/issues/231',
  ]) {
    const line = `Bugs found and not fixed: ${ticket}`;
    assert.ok(!passes(`${line}\n\n${LABEL}`), line);
    const example = `Bugs found and not fixed: none\n\n\`\`\`\n${line}\n\`\`\``;
    assert.ok(!passes(`${example}\n\n${LABEL}`), example);
  }
});

test('a person and an update bot need no line', () => {
  assert.ok(passes('Fixes the menu.'));
  assert.ok(passes(template));
  assert.ok(passes(`Bump something\n\n${TOOL_LINE}`, 'renovate[bot]'));
});
