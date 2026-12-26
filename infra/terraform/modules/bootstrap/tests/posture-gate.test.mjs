// The WIF attribute mapping that gates ci-posture-scan (posture_gate.cel.tftpl), evaluated with a
// CEL engine against GitHub OIDC claim fixtures: only the weekly Prowler check, cloud-posture.yml on
// main, scheduled or run by hand, may read the project's settings as that identity.
//
//   node --test infra/terraform/modules/bootstrap/tests/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claims, expression, gate, repository } from './claims.mjs';

const postureGate = (c) => gate('posture_gate.cel.tftpl', c);
const ref = (file, branch = 'refs/heads/main') =>
  `${repository}/.github/workflows/${file}@${branch}`;
const scan = (overrides = {}) =>
  claims({
    workflow: 'cloud-posture.yml',
    event_name: 'schedule',
    ...overrides,
  });

test('fits the 2048-character attribute-mapping limit', () => {
  assert.ok(expression('posture_gate.cel.tftpl').length < 2048);
});

test('allows the weekly scan on main', () =>
  assert.equal(postureGate(scan()), 'allowed'));

test('allows a scan run by hand on main', () =>
  assert.equal(
    postureGate(scan({ event_name: 'workflow_dispatch' })),
    'allowed',
  ));

const denied = {
  'a run by hand on another branch': scan({
    event_name: 'workflow_dispatch',
    ref: 'refs/heads/feature',
  }),
  'branch code of the workflow, ref main': scan({
    job_workflow_ref: ref('cloud-posture.yml', 'refs/heads/feature'),
  }),
  'a pull request': scan({
    event_name: 'pull_request',
    ref: 'refs/pull/1/merge',
  }),
  'a push to main': scan({ event_name: 'push' }),
  'another workflow on main': scan({ workflow: 'tofu-drift.yml' }),
  'another workflow calling it': scan({ workflow_ref: ref('tofu-apply.yml') }),
  'another repository': scan({
    job_workflow_ref:
      'someone/monorepo/.github/workflows/cloud-posture.yml@refs/heads/main',
    workflow_ref:
      'someone/monorepo/.github/workflows/cloud-posture.yml@refs/heads/main',
  }),
};
for (const [name, c] of Object.entries(denied)) {
  test(`denies ${name}`, () => assert.equal(postureGate(c), 'denied'));
}
