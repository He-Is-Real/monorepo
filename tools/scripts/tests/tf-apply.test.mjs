// tools/scripts/tf-apply.sh against real OpenTofu and a local state file: tofu-apply.yml's
// apply jobs apply their saved plan, and when another apply changed the state in between (a
// local `tf.sh <root> apply` while the pipeline waited on CI, as in runs 47895235118 and
// 49424237222), they plan again at the same commit and apply that, instead of failing with
// "Saved plan is stale". Needs `tofu` on PATH (mise install; CI's setup-opentofu step).
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../tf-apply.sh', import.meta.url));

const work = mkdtempSync(join(tmpdir(), 'tf-apply-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

// Stands in for tf.sh: the same subcommands, run against the scratch root with a local backend.
const tfSh = join(work, 'tf.sh');
writeFileSync(
  tfSh,
  `#!/usr/bin/env bash
set -euo pipefail
root="$1"; shift
case "$root" in bunny-mask) echo "mask $*" >> "$TF_APPLY_TEST_CALLS"; exit 0 ;; esac
echo "$root $1" >> "$TF_APPLY_TEST_CALLS"
if [ "$1" = plan-summary ]; then
  tofu -chdir="$TF_APPLY_TEST_ROOT" show -json "$2" |
    jq -r '[.resource_changes[] | select(.change.actions != ["no-op"]) | "\\(.change.actions | join(",")) \\(.address)"] | (.[]), "changes: \\(length)"'
  exit 0
fi
exec tofu -chdir="$TF_APPLY_TEST_ROOT" "$@"
`,
);
chmodSync(tfSh, 0o755);

let root, calls, summary, env;

beforeEach(() => {
  root = mkdtempSync(join(work, 'root-'));
  calls = join(root, 'calls');
  summary = join(root, 'summary.md');
  writeFileSync(calls, '');
  writeFileSync(summary, '');
  writeFileSync(
    join(root, 'main.tf'),
    'variable "v" {\n  default = "one"\n}\nresource "terraform_data" "x" {\n  input = var.v\n}\n',
  );
  env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GITHUB_ACTIONS: 'true',
    GITHUB_STEP_SUMMARY: summary,
    TF_SH: tfSh,
    TF_APPLY_TEST_ROOT: root,
    TF_APPLY_TEST_CALLS: calls,
  };
  tofu('init', '-input=false');
});

const tofu = (...args) => {
  const result = spawnSync('tofu', [`-chdir=${root}`, ...args], {
    encoding: 'utf8',
    env,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
};
// The pipeline's saved plan, then (optionally) someone else's apply before the pipeline applies.
const savedPlan = () => {
  const plan = join(root, 'ci.tfplan');
  tofu('plan', '-input=false', `-out=${plan}`);
  return plan;
};
const otherApply = (value) =>
  tofu('apply', '-input=false', '-auto-approve', `-var=v=${value}`);
const applied = () =>
  JSON.parse(readFileSync(join(root, 'terraform.tfstate'), 'utf8')).resources[0]
    .instances[0].attributes.input.value;
const run = (rootName, plan, log) =>
  spawnSync(script, [rootName, plan, ...(log ? [log] : [])], {
    encoding: 'utf8',
    env,
  });

test('a fresh saved plan is applied as it is, with no second plan', () => {
  const result = run('gcp', savedPlan());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(applied(), 'one');
  assert.match(result.stdout, /Apply complete!/);
  assert.equal(readFileSync(calls, 'utf8'), 'gcp apply\n');
});

test('a stale saved plan is planned again at the same commit and applied', () => {
  const plan = savedPlan();
  otherApply('two');
  const result = run('gcp', plan);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // The commit's config wins over the other apply, as the next run would have made it.
  assert.equal(applied(), 'one');
  assert.match(result.stdout, /Saved plan is stale/);
  assert.match(result.stdout, /planning again/i);
  assert.equal(
    readFileSync(calls, 'utf8'),
    'gcp apply\ngcp plan\ngcp plan-summary\ngcp apply\n',
  );
  const said = readFileSync(summary, 'utf8');
  assert.match(said, /stale/);
  assert.match(said, /update terraform_data\.x/);
});

test('a stale saved plan whose changes the other apply already made applies nothing more', () => {
  const plan = savedPlan();
  otherApply('one');
  const result = run('gcp', plan);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(applied(), 'one');
  assert.match(result.stdout, /nothing left to change/);
  assert.equal(readFileSync(calls, 'utf8'), 'gcp apply\ngcp plan\n');
});

test('any other apply failure fails, with no second plan', () => {
  const bad = join(root, 'bad.tfplan');
  writeFileSync(bad, 'not a plan');
  const result = run('gcp', bad);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /planning again/i);
  assert.equal(readFileSync(calls, 'utf8'), 'gcp apply\n');
});

test('bunny: tofu output goes only to the private log; the job log gets the summary', () => {
  writeFileSync(
    join(root, 'main.tf'),
    'variable "v" {\n  default = "KEY-one"\n}\nresource "terraform_data" "x" {\n  input = var.v\n}\n',
  );
  const plan = savedPlan();
  otherApply('KEY-two');
  const log = join(root, 'private.log');
  const result = run('bunny', plan, log);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(applied(), 'KEY-one');
  assert.doesNotMatch(result.stdout + result.stderr, /KEY-/);
  assert.doesNotMatch(readFileSync(summary, 'utf8'), /KEY-/);
  assert.match(result.stdout, /update terraform_data\.x/);
  const privateLog = readFileSync(log, 'utf8');
  assert.match(privateLog, /Saved plan is stale/);
  assert.match(privateLog, /KEY-one/);
  // State the other apply wrote may hold keys the job hasn't masked yet.
  assert.match(readFileSync(calls, 'utf8'), /^bunny apply\nmask state\n/);
});

test('refuses roots outside dev and runs only in GitHub Actions', () => {
  for (const other of ['bootstrap', 'org']) {
    const result = run(other, savedPlan());
    assert.equal(result.status, 64, other);
  }
  env.GITHUB_ACTIONS = '';
  assert.equal(run('gcp', savedPlan()).status, 1);
  assert.equal(readFileSync(calls, 'utf8'), '');
});
