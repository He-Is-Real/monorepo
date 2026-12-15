// worker-os.yml: the machines follow each image's dev tag (CWA-16), and every image they follow
// has its disk files published as a release (CWA-41). The publish matrix runs with fail-fast off,
// so one machine's job can push while the other fails, and the release needs both. So only the
// release job moves dev, and only after the release is made (#411).
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const workflow = parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../.github/workflows/worker-os.yml', import.meta.url),
    ),
    'utf8',
  ),
);
const runOf = (step) => step.run ?? '';
// A step that writes a worker-os image's dev tag: it pushes or copies an image, names worker-os
// and names the dev tag.
const movesDev = (step) =>
  /podman push|skopeo copy/.test(runOf(step)) &&
  /worker-os/.test(runOf(step)) &&
  /\bdev\b/.test(runOf(step));

test('no publish step moves the worker-os dev tag (#411)', () => {
  const steps = workflow.jobs.publish.steps;
  for (const step of steps)
    assert.ok(!movesDev(step), `publish step "${step.name}" moves dev`);
});

test('the release job moves dev for both machines, after publishing the release (#411)', () => {
  const steps = workflow.jobs.release.steps;
  const release = steps.findIndex((s) =>
    /gh release (create|edit)/.test(runOf(s)),
  );
  const move = steps.findIndex(movesDev);
  assert.ok(release >= 0, 'the release job publishes a release');
  assert.ok(move > release, 'dev moves in a step after the release');
  assert.equal(workflow.jobs.release.permissions.packages, 'write');
  for (const machine of ['pc', 'pi'])
    assert.match(
      runOf(steps[move]) + JSON.stringify(steps[move].env ?? {}),
      new RegExp(machine),
    );
});
