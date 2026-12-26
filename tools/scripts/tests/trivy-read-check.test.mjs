// tools/scripts/trivy-read-check.sh: the configuration scan fails when Trivy left out a file it
// should have read, so a partly read scan never shows as a clean one (SCN-2).
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const script = fileURLToPath(
  new URL('../trivy-read-check.sh', import.meta.url),
);
const dir = tempFolder('trivy-read-check-');

let n = 0;
const write = (content) => {
  const path = join(dir, `${n++}`);
  if (content !== undefined)
    writeFileSync(
      path,
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  return path;
};
const result = (Type, Target) => ({ Type, Target, Class: 'config' });
const report = {
  Results: [
    result('terraform', 'infra/terraform/live/dev/gcp'),
    result('terraform', 'infra/terraform/modules/gcp/gke.tf'),
    result('kubernetes', 'rendered/k8s.yaml'),
    result('dockerfile', 'tools/docker/a.Dockerfile'),
  ],
};
const expected = ['rendered/k8s.yaml', 'tools/docker/a.Dockerfile'];
const cleanLog =
  '2026-12-26T19:04:27Z\tINFO\tMisconfiguration scanning is enabled\n' +
  '2026-12-26T19:04:27Z\tWARN\t[terraform parser] Variable values were not found\n';
const check = (scan, log, files = expected) =>
  spawnSync('bash', [script, write(scan), write(log), ...files], {
    encoding: 'utf8',
  });

test('a scan that read every file passes', () => {
  const out = check(report, cleanLog);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, '- Trivy: every file read\n');
});

test('a file Trivy could not parse fails, naming the file and nothing from inside it', () => {
  const log =
    cleanLog +
    '2026-12-26T19:04:26Z\tERROR\t[terraform parser] Error parsing file\tmodule="root" ' +
    'file_path="infra/terraform/modules/gcp/broken.tf" cause="  secret_text = " err="x"\n';
  const out = check(report, log);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /::error::Trivy could not read/);
  assert.match(out.stderr, /infra\/terraform\/modules\/gcp\/broken\.tf/);
  assert.doesNotMatch(out.stderr, /secret_text/);
});

// A check of Trivy's own that crashes (KSV-0109 on the identity-check ConfigMap, a Trivy bug)
// read the file; the other checks still ran. Shown as a warning naming the check, not a failure.
test('a Trivy check that crashed is a warning naming the check, not a failure', () => {
  const log =
    cleanLog +
    '2026-12-26T19:10:41Z\tERROR\t[rego] Error occurred while applying rule from check\trule="deny" ' +
    'file_path="home/u/.cache/trivy/policy/content/policies/kubernetes/policies/configMap_with_secrets.rego" ' +
    'err="conflict: \\" token = signin(\\"migrator\\"\\""\n';
  const out = check(report, log);
  assert.equal(out.status, 0, out.stderr);
  assert.match(
    out.stderr,
    /::warning::Trivy check configMap_with_secrets\.rego could not run/,
  );
  assert.doesNotMatch(out.stderr, /signin/);
});

test('a file left out of the report fails, naming it', () => {
  const out = check(report, cleanLog, [...expected, 'apps/x/broken.yaml']);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /::error::Trivy did not read apps\/x\/broken\.yaml/);
});

test('a report with no OpenTofu, or a missing or broken report or log, fails', () => {
  const noTofu = {
    Results: report.Results.filter((r) => r.Type !== 'terraform'),
  };
  for (const [name, scan, log] of [
    ['no OpenTofu', noTofu, cleanLog],
    ['missing report', undefined, cleanLog],
    ['broken report', '{"Results": [', cleanLog],
    ['missing log', report, undefined],
  ]) {
    const out = check(scan, log);
    assert.equal(out.status, 1, name);
    assert.match(out.stderr, /::error::/, name);
  }
});

test('wrong use exits 64', () => {
  assert.equal(spawnSync('bash', [script], { encoding: 'utf8' }).status, 64);
});
