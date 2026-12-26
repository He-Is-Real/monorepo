// tools/scripts/pr-ticket-line.mjs: which pull request descriptions pass.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../pr-ticket-line.mjs', import.meta.url));
const template = readFileSync(
  new URL('../../../.github/pull_request_template.md', import.meta.url),
  'utf8',
);

const passes = (body, author = 'someone') =>
  spawnSync(process.execPath, [script], {
    input: body,
    encoding: 'utf8',
    env: { ...process.env, PR_AUTHOR: author },
  }).status === 0;

test('a description passes with any one of the three lines', () => {
  assert.ok(passes('## Ticket\r\n\r\nCloses He-Is-Real/project#1\r\n\r\nMore'));
  assert.ok(passes('Part of He-Is-Real/project#1, the first of two'));
  assert.ok(passes('No ticket: a typing mistake in a comment'));
});

test('a description fails with none of them, or with one left unfinished', () => {
  for (const body of [
    '',
    'Fixes the menu.',
    'Closes #1',
    'Closes He-Is-Real/project#',
    'Closes He-Is-Real/project#<number>',
    'No ticket:',
    'No ticket: <reason>',
    'No ticket: public issue #',
    'No ticket: public issue #number',
    'No ticket: public issue #<number>',
    'It says No ticket: in the middle of a sentence',
    '<!--\nCloses He-Is-Real/project#1\n-->',
    '<!-- never closed\nCloses He-Is-Real/project#1',
    '```\nCloses He-Is-Real/project#1\n```',
  ])
    assert.ok(!passes(body), JSON.stringify(body));
});

test('the template passes only once it is filled in', () => {
  assert.ok(!passes(template));
  const line = 'No ticket: public issue #<number>';
  assert.ok(template.includes(line));
  assert.ok(passes(template.replace(line, 'No ticket: public issue #1')));
  assert.ok(passes(template.replace(line, 'Closes He-Is-Real/project#1')));
  assert.ok(
    passes(template.replace(line, 'No ticket: a typing mistake in a comment')),
  );
});

test('automatic dependency updates need no line', () => {
  assert.ok(passes('Bump something', 'renovate[bot]'));
  assert.ok(passes('Bump something', 'dependabot[bot]'));
  assert.ok(!passes('Bump something', 'renovate'));
});
