// The WIF attribute mapping that gates ci-dev-tester (dev_test_gate.cel.tftpl), evaluated with a
// CEL engine against GitHub OIDC claim fixtures: only "Dev behavioural tests", dispatched on main,
// may read the staff test accounts' addresses.
//
//   node --test infra/terraform/modules/bootstrap/tests/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claims, expression, gate, repository } from './claims.mjs';

const devTestGate = (c) => gate('dev_test_gate.cel.tftpl', c);
const ref = (file, branch = 'refs/heads/main') =>
  `${repository}/.github/workflows/${file}@${branch}`;
const dispatched = (overrides = {}) =>
  claims({
    workflow: 'dev-behavioural-tests.yml',
    event_name: 'workflow_dispatch',
    ...overrides,
  });

test('fits the 2048-character attribute-mapping limit', () => {
  assert.ok(expression('dev_test_gate.cel.tftpl').length < 2048);
});

test('allows Dev behavioural tests, dispatched on main', () =>
  assert.equal(devTestGate(dispatched()), 'allowed'));

const denied = {
  'a dispatch on another branch': dispatched({ ref: 'refs/heads/feature' }),
  'branch code of the workflow, ref main': dispatched({
    job_workflow_ref: ref('dev-behavioural-tests.yml', 'refs/heads/feature'),
  }),
  'a push to main': dispatched({ event_name: 'push' }),
  'a pull request': dispatched({
    event_name: 'pull_request',
    ref: 'refs/pull/1/merge',
  }),
  'Reset dev data, which needs no address': dispatched({
    workflow: 'reset-dev-data.yml',
  }),
  'another workflow calling it': dispatched({
    workflow_ref: ref('tofu-apply.yml'),
  }),
  'another repository': dispatched({
    job_workflow_ref:
      'someone/monorepo/.github/workflows/dev-behavioural-tests.yml@refs/heads/main',
    workflow_ref:
      'someone/monorepo/.github/workflows/dev-behavioural-tests.yml@refs/heads/main',
  }),
};
for (const [name, c] of Object.entries(denied)) {
  test(`denies ${name}`, () => assert.equal(devTestGate(c), 'denied'));
}
