// tofu-apply.yml: when gcp's saved plan went stale and tf-apply.sh planned it again, wave 2
// (cluster, images) must not apply a plan made before that. cluster and images read gcp's
// outputs, and OpenTofu doesn't mark their plans stale when gcp's state changes, so an early
// cluster plan made while another apply's gcp outputs were in state would put those outputs
// back on the cluster after gcp went back to main (Codex review of #472).
//
// Two real roots with local state: "gcp" (an output) and "cluster" (reads it through
// terraform_remote_state). The run is driven by the workflow's own `if:` conditions and OBJECT
// expressions, so the test fails if the routing changes. Needs `tofu` on PATH.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const script = join(repo, 'tools/scripts/tf-apply.sh');
const stage = join(repo, 'tools/scripts/tf-stage.sh');
const workflow = parse(
  readFileSync(join(repo, '.github/workflows/tofu-apply.yml'), 'utf8'),
);

/** A GitHub Actions expression over `needs` only, as in tf-apply-order.test.mjs. */
function evaluate(expression, needs) {
  const body = expression
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .replace(/\}\},\$\{\{[\s\S]*$/, ''); // the first of several (superseded's CLUSTER)
  assert.match(
    body,
    /^[\s\w.()'=!&|:-]*$/,
    'unexpected syntax in the condition',
  );
  const js = body
    .replace(/always\(\)/g, 'true')
    .replace(
      /needs\.([\w-]+)\.(result|outputs\.([\w-]+))/g,
      (_, job, __, output) =>
        JSON.stringify(
          (output ? needs[job]?.outputs?.[output] : needs[job]?.result) ?? '',
        ),
    )
    .replace(/!=/g, '!==')
    .replace(/([^!=])==([^=])/g, '$1===$2');
  return Function(`"use strict"; return (${js});`)();
}

const work = mkdtempSync(join(tmpdir(), 'tf-apply-wave2-test-'));
after(() => rmSync(work, { recursive: true, force: true }));
const dirs = { gcp: join(work, 'gcp'), cluster: join(work, 'cluster') };
for (const dir of Object.values(dirs)) mkdirSync(dir);

writeFileSync(
  join(dirs.gcp, 'main.tf'),
  `variable "v" {
  default = "one"
}
variable "image" {
  default = "new"
}
resource "terraform_data" "image" {
  input = var.image
}
output "o" {
  value = var.v
}
`,
);
writeFileSync(
  join(dirs.cluster, 'main.tf'),
  `data "terraform_remote_state" "gcp" {
  backend = "local"
  config = {
    path = "${join(dirs.gcp, 'terraform.tfstate')}"
  }
}
resource "terraform_data" "x" {
  input = data.terraform_remote_state.gcp.outputs.o
}
`,
);

const tfSh = join(work, 'tf.sh');
writeFileSync(
  tfSh,
  `#!/usr/bin/env bash
set -euo pipefail
root="$1"; shift
dir="$TF_APPLY_TEST_WORK/$root"
if [ "$1" = plan-summary ]; then
  tofu -chdir="$dir" show -json "$2" |
    jq -r '[.resource_changes[] | select(.change.actions != ["no-op"]) | "\\(.change.actions | join(",")) \\(.address)"] | (.[]), "changes: \\(length)"'
  exit 0
fi
exec tofu -chdir="$dir" "$@"
`,
);
chmodSync(tfSh, 0o755);

const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GITHUB_ACTIONS: 'true',
  GITHUB_STEP_SUMMARY: join(work, 'summary.md'),
  GITHUB_OUTPUT: join(work, 'output'),
  TF_SH: tfSh,
  TF_APPLY_TEST_WORK: work,
};
writeFileSync(env.GITHUB_OUTPUT, '');

const tofu = (root, ...args) =>
  spawnSync('tofu', [`-chdir=${dirs[root]}`, ...args], {
    encoding: 'utf8',
    env,
  });
const ok = (result) => {
  assert.ok([0, 2].includes(result.status), result.stdout + result.stderr);
  return result.status;
};
// A plan job: saves the plan, `changes` and `object` as the workflow's plan jobs do.
const planJob = (root, name) => {
  const object = join(work, `${name}.tfplan`);
  const code = ok(
    tofu(root, 'plan', '-input=false', '-detailed-exitcode', `-out=${object}`),
  );
  return {
    result: 'success',
    outputs: { changes: code === 2 ? 'true' : 'false', object },
  };
};
const state = (root) =>
  JSON.parse(readFileSync(join(dirs[root], 'terraform.tfstate'), 'utf8'));

test('after a gcp re-plan, wave 2 plans again and the cluster matches the gcp it ends with', () => {
  // dev as main left it: gcp output "one", the cluster built from it, an older image.
  for (const root of ['gcp', 'cluster']) ok(tofu(root, 'init', '-input=false'));
  ok(tofu('gcp', 'apply', '-input=false', '-auto-approve', '-var=image=old'));
  ok(tofu('cluster', 'apply', '-input=false', '-auto-approve'));

  const needs = {
    target: { result: 'success' },
    ci: { result: 'success' },
    'go-1': { result: 'success', outputs: { go: 'true' } },
  };
  // plan-gcp: only an image changes, no output, so wave 2 plans early.
  needs['plan-gcp'] = planJob('gcp', 'gcp');
  assert.equal(needs['plan-gcp'].outputs.changes, 'true');
  needs['plan-gcp'].outputs.wave2 = 'early';

  // A developer applies a test branch to dev's gcp: output "two".
  ok(
    tofu(
      'gcp',
      'apply',
      '-input=false',
      '-auto-approve',
      '-var=v=two',
      '-var=image=branch',
    ),
  );

  // The early cluster plan reads gcp's outputs now: "two".
  assert.ok(evaluate(workflow.jobs['plan-cluster'].if, needs));
  needs['plan-cluster'] = planJob('cluster', 'cluster-early');

  // apply-gcp: the saved plan is stale; tf-apply.sh plans again and puts main's gcp back.
  const applied = spawnSync(script, ['gcp', needs['plan-gcp'].outputs.object], {
    encoding: 'utf8',
    env,
  });
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const outputs = Object.fromEntries(
    readFileSync(env.GITHUB_OUTPUT, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('=')),
  );
  needs['apply-gcp'] = { result: 'success', outputs };
  needs['stage-gcp'] = { result: 'success', outputs: { result: 'ok' } };

  needs['plan-cluster-late'] = evaluate(
    workflow.jobs['plan-cluster-late'].if,
    needs,
  )
    ? planJob('cluster', 'cluster-late')
    : { result: 'skipped', outputs: {} };
  for (const images of ['plan-images', 'plan-images-late'])
    needs[images] = { result: 'skipped', outputs: {} };

  needs['go-2'] = evaluate(workflow.jobs['go-2'].if, needs)
    ? { result: 'success', outputs: { go: 'true' } }
    : { result: 'skipped', outputs: {} };

  const job = workflow.jobs['apply-cluster'];
  if (evaluate(job.if, needs)) {
    const object = evaluate(job.env.OBJECT, needs);
    assert.equal(
      ok(tofu('cluster', 'apply', '-input=false', object)),
      0,
      'apply-cluster',
    );
    needs['apply-cluster'] = { result: 'success' };
  } else {
    needs['apply-cluster'] = { result: 'skipped' };
  }

  const gcp = state('gcp').outputs.o.value;
  const cluster = state('cluster').resources.find(
    (r) => r.type === 'terraform_data',
  ).instances[0].attributes.input.value;
  assert.equal(gcp, 'one');
  assert.equal(cluster, gcp, 'the cluster was built from a stale gcp output');

  // And the run records cluster as fine, not blocked.
  const stageEnv = workflow.jobs['stage-cluster'].steps.find(
    (s) => s.id === 'stage',
  ).env;
  const args = ['PREV', 'PLAN', 'CHANGES', 'GO', 'APPLY'].map((k) =>
    evaluate(stageEnv[k], needs),
  );
  const result = spawnSync(stage, [args[0], 'true', ...args.slice(1)], {
    encoding: 'utf8',
  });
  assert.equal(result.stdout.trim(), 'ok', JSON.stringify(args));
});

test('without a gcp re-plan, an early run applies its early cluster plan and plans no second time', () => {
  const needs = {
    target: { result: 'success' },
    ci: { result: 'success' },
    'go-1': { result: 'success', outputs: { go: 'true' } },
    'plan-gcp': {
      result: 'success',
      outputs: { changes: 'true', wave2: 'early' },
    },
    'plan-cluster': {
      result: 'success',
      outputs: { changes: 'true', object: 'early.tfplan' },
    },
    'apply-gcp': { result: 'success', outputs: {} },
    'stage-gcp': { result: 'success', outputs: { result: 'ok' } },
    'plan-images': { result: 'skipped', outputs: {} },
    'plan-images-late': { result: 'skipped', outputs: {} },
  };
  assert.equal(evaluate(workflow.jobs['plan-cluster-late'].if, needs), false);
  needs['plan-cluster-late'] = { result: 'skipped', outputs: {} };
  assert.ok(evaluate(workflow.jobs['go-2'].if, needs));
  needs['go-2'] = { result: 'success', outputs: { go: 'true' } };
  const job = workflow.jobs['apply-cluster'];
  assert.ok(evaluate(job.if, needs));
  assert.equal(evaluate(job.env.OBJECT, needs), 'early.tfplan');
});

test('every job lists in `needs` each job whose results it reads (an unlisted one reads as empty)', () => {
  for (const [name, job] of Object.entries(workflow.jobs)) {
    const listed = [job.needs ?? []].flat();
    const read = new Set(
      [...JSON.stringify(job).matchAll(/needs\.([\w-]+)\./g)].map((m) => m[1]),
    );
    for (const other of read)
      assert.ok(
        listed.includes(other),
        `${name} reads ${other} but doesn't need it`,
      );
  }
});
