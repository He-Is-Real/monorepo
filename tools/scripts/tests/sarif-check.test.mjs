// tools/scripts/sarif-check.sh: the security scan uploads a result only when the scanner really
// wrote one, so a broken scan never shows as a clean one (SCN-2).
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const script = fileURLToPath(new URL('../sarif-check.sh', import.meta.url));
const dir = tempFolder('sarif-check-');

let n = 0;
const check = (content, tool = 'Trivy') => {
  const file = join(dir, `${n++}.sarif`);
  if (content !== undefined)
    writeFileSync(
      file,
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  return spawnSync('bash', [script, file, tool], { encoding: 'utf8' });
};
const run = (name, results) => ({ tool: { driver: { name } }, results });

test('a result with findings or with none passes, and the summary line names no finding', () => {
  const finding = { ruleId: 'CVE-1', message: { text: 'secret detail' } };
  for (const results of [[finding], []]) {
    const out = check({ version: '2.1.0', runs: [run('Trivy', results)] });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, '- Trivy: result file checked\n');
  }
});

test('a run that ended well, with notes or warnings from the tool, passes', () => {
  const invocations = [
    {
      executionSuccessful: true,
      toolExecutionNotifications: [
        { level: 'warning', message: { text: 'w' } },
      ],
      toolConfigurationNotifications: [
        { level: 'note', message: { text: 'n' } },
      ],
    },
  ];
  const out = check({ runs: [{ ...run('Trivy', []), invocations }] });
  assert.equal(out.status, 0, out.stderr);
});

test('a missing, empty, broken or wrong file fails', () => {
  const cases = {
    missing: undefined,
    empty: '',
    'not JSON': '{"runs": [',
    'no runs': { runs: [] },
    'another tool': { runs: [run('zizmor', [])] },
    'one run from another tool': { runs: [run('Trivy', []), run('x', [])] },
    'no results list': { runs: [{ tool: { driver: { name: 'Trivy' } } }] },
    'a run that says it failed': {
      runs: [
        { ...run('Trivy', []), invocations: [{ executionSuccessful: false }] },
      ],
    },
    'an error from running the tool': {
      runs: [
        {
          ...run('Trivy', []),
          invocations: [
            {
              executionSuccessful: true,
              toolExecutionNotifications: [
                { level: 'error', message: { text: 'e' } },
              ],
            },
          ],
        },
      ],
    },
    "an error in the tool's configuration": {
      runs: [
        {
          ...run('Trivy', []),
          invocations: [
            {
              executionSuccessful: true,
              toolConfigurationNotifications: [
                { level: 'error', message: { text: 'e' } },
              ],
            },
          ],
        },
      ],
    },
  };
  for (const [name, content] of Object.entries(cases)) {
    const out = check(content);
    assert.equal(out.status, 1, name);
    assert.match(
      out.stderr,
      /::error::Trivy wrote no usable SARIF result/,
      name,
    );
  }
});

test('wrong use exits 64', () => {
  const out = spawnSync('bash', [script], { encoding: 'utf8' });
  assert.equal(out.status, 64);
});
