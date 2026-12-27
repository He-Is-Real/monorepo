// The weekly Prowler check of our Google Cloud settings (tools/scripts/cloud-posture.sh), run as the
// workflow runs it, against a stub `prowler` and a stub `gcloud`. Findings never fail the run and
// never reach the public log; a scan that broke or checked nothing does fail.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { tempFolder } from './temp-folder.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const script = join(repo, 'tools/scripts/cloud-posture.sh');

// A finding's text that must stay in the private results.
const PRIVATE = 'bucket-with-a-weakness';

// prowler: writes the OCSF file with STUB_FINDINGS failed findings plus a MANUAL result for each check
// in STUB_MANUAL (comma-separated), writes the lines of STUB_LOG at or above its log level to its
// log file (as Prowler does, LOG_LEVEL in the environment wins over --log-level), prints a finding,
// and exits STUB_EXIT. Records its arguments. `--list-checks-json` lists STUB_CHECKS.
const STUB_PROWLER = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" > "$STUB_DIR/prowler.args"
[ "$1" != --version ] || exit 0
if [ "$2" = --list-checks-json ]; then
  printf '{"gcp": [%s]}' "$STUB_CHECKS"; exit 0
fi
out='' log='' level=WARNING
while [ $# -gt 0 ]; do
  case "$1" in --output-directory) out="$2" ;; --log-file) log="$2" ;; --log-level) level="$2" ;; esac
  shift
done
level="\${LOG_LEVEL:-$level}"
rank() { case "$1" in DEBUG) echo 0 ;; INFO) echo 1 ;; WARNING) echo 2 ;; ERROR) echo 3 ;; *) echo 4 ;; esac; }
mkdir -p "$out/compliance"
echo '${PRIVATE} FAIL' # Prowler prints its findings
if [ "$STUB_FINDINGS" != none ]; then
  python3 -c '
import json, sys
def result(status, check):
    return {"status_code": status, "metadata": {"event_code": check}, "resources": [{"name": "${PRIVATE}"}]}
found = [result("FAIL", "stub_check")] * int(sys.argv[1])
found += [result("MANUAL", check) for check in sys.argv[3].split(",") if check]
json.dump(found, open(sys.argv[2], "w"))' "$STUB_FINDINGS" "$out/posture.ocsf.json" "$STUB_MANUAL"
fi
: > "$log"
while IFS= read -r line; do
  [ -n "$line" ] || continue
  at="$(sed -n -E 's/.*"level": "([A-Z]+)".*/\\1/p' <<<"$line")"
  if [ "$(rank "$at")" -ge "$(rank "$level")" ]; then echo "$line" >> "$log"; fi
done <<<"$STUB_LOG"
exit "$STUB_EXIT"
`;

// One line of Prowler's log file, in its format (prowler/lib/logger.py).
const logLine = (level, module, message) =>
  `{"timestamp": "2026-12-28 05:44:01,000", "filename": "${module}.py:1", "level": "${level}", "module": "${module}", "message": "${message}"}`;

// gcloud auth print-access-token: prints a token. curl -X PUT --upload-file <file> … <url>: stores
// the file in STUB_DIR/bucket under the URL's last part and records the URL and headers, or fails
// when STUB_UPLOAD=fail.
const STUB_GCLOUD = `#!/usr/bin/env bash
[ "$*" = 'auth print-access-token' ] && echo stub-token
`;
const STUB_CURL = `#!/usr/bin/env bash
set -euo pipefail
[ "$STUB_UPLOAD" = ok ] || exit 22
file='' headers=''
while [ $# -gt 0 ]; do
  case "$1" in
  --upload-file) file="$2"; shift ;;
  -H) case "$2" in @*) headers+="$(cat "\${2#@}")"$'\\n' ;; *) headers+="$2"$'\\n' ;; esac; shift ;;
  https://*) url="$1" ;;
  esac
  shift
done
mkdir -p "$STUB_DIR/bucket"
cp "$file" "$STUB_DIR/bucket/\${url##*/}"
echo "$url" > "$STUB_DIR/url"
printf '%s' "$headers" > "$STUB_DIR/headers"
`;

// python3: 3.12, and makes no venv. The venv's python: installs nothing, and `pip check` prints
// STUB_PIP_CHECK, failing when it says anything (or when STUB_PIP_EXIT says so).
const STUB_PYTHON3 = `#!/usr/bin/env bash
`;
const STUB_VENV_PYTHON = `#!/usr/bin/env bash
[ "\${!#}" = check ] || exit 0
[ -z "$STUB_PIP_WARNING" ] || echo "$STUB_PIP_WARNING" >&2
[ -z "$STUB_PIP_CHECK" ] || { echo "$STUB_PIP_CHECK"; exit 1; }
exit "$STUB_PIP_EXIT"
`;

function setup(command) {
  const dir = tempFolder('cloud-posture-');
  mkdirSync(join(dir, 'venv/bin'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'venv/bin/prowler'), STUB_PROWLER);
  writeFileSync(join(dir, 'bin/gcloud'), STUB_GCLOUD);
  writeFileSync(join(dir, 'bin/curl'), STUB_CURL);
  writeFileSync(join(dir, 'venv/bin/python'), STUB_VENV_PYTHON);
  for (const f of [
    'venv/bin/prowler',
    'venv/bin/python',
    'bin/gcloud',
    'bin/curl',
  ])
    chmodSync(join(dir, f), 0o755);
  // Only for install: scan and the stub prowler use the real one.
  if (command === 'install')
    writeFileSync(join(dir, 'bin/python3'), STUB_PYTHON3, { mode: 0o755 });
  writeFileSync(join(dir, 'summary.md'), '');
  return dir;
}

function run(command, overrides = {}) {
  const dir = setup(command);
  const env = {
    // The CRAP report's bash trace (tools/scripts/crap-report.mjs, TRACED_TESTS).
    ...(process.env.BASH_ENV && { BASH_ENV: process.env.BASH_ENV }),
    PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
    HOME: dir,
    TMPDIR: dir,
    STUB_DIR: dir,
    STUB_FINDINGS: '5',
    STUB_EXIT: '3',
    STUB_LOG: '',
    STUB_MANUAL: '',
    STUB_UPLOAD: 'ok',
    STUB_CHECKS: '',
    STUB_PIP_CHECK: '',
    STUB_PIP_WARNING: '',
    STUB_PIP_EXIT: '0',
    POSTURE_PROJECT: 'heisreal-dev',
    POSTURE_BUCKET: 'heisreal-dev-posture',
    POSTURE_RUN: 'run-1',
    GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
    ...overrides,
  };
  const result = spawnSync('bash', [script, command, join(dir, 'venv')], {
    env,
    encoding: 'utf8',
  });
  const read = (file) =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '';
  return {
    ...result,
    log: result.stdout + result.stderr,
    summary: read('summary.md'),
    args: read('prowler.args'),
    url: read('url').trim(),
    headers: read('headers'),
    archive: (name) => {
      const list = spawnSync('tar', ['-tzf', join(dir, 'bucket', name)], {
        encoding: 'utf8',
      });
      return list.stdout;
    },
  };
}

test('failed findings pass the run, and their results go only to the bucket', () => {
  const r = run('scan');
  assert.equal(r.status, 0, r.log);
  assert.equal(
    r.url,
    'https://storage.googleapis.com/heisreal-dev-posture/run-1.tar.gz',
  );
  // Create-only: never replaces an earlier scan's results.
  assert.match(r.headers, /^x-goog-if-generation-match: 0$/m);
  assert.match(r.headers, /^Authorization: Bearer stub-token$/m);
  assert.match(r.headers, /^Content-MD5: \S+$/m);
  assert.match(r.summary, /gs:\/\/heisreal-dev-posture\/run-1\.tar\.gz/);
  const files = r.archive('run-1.tar.gz');
  for (const file of ['posture.ocsf.json', 'prowler.out', 'prowler.log'])
    assert.match(files, new RegExp(`run-1/${file.replace('.', '\\.')}`));
  assert.doesNotMatch(files, /compliance/);
  assert.doesNotMatch(r.log, new RegExp(PRIVATE));
  assert.doesNotMatch(r.summary, new RegExp(PRIVATE));
  assert.match(r.summary, /heisreal-dev \(5 results\)/);
});

test('scans the named project with the mute file and every exclusion', () => {
  const r = run('scan');
  assert.match(r.args, /^gcp --project-id heisreal-dev /);
  assert.match(
    r.args,
    /--mutelist-file \S+\/tools\/scripts\/\.\.\/prowler\/mutelist\.yaml/,
  );
  const excluded = readFileSync(
    join(repo, 'tools/prowler/excluded-checks.txt'),
    'utf8',
  )
    .split('\n')
    .filter((l) => l && !l.startsWith('#'));
  assert.ok(excluded.length > 0);
  assert.match(r.args, new RegExp(`--excluded-check ${excluded.join(' ')} --`));
});

test('a run with no failed finding passes', () => {
  assert.equal(run('scan', { STUB_EXIT: '0' }).status, 0);
});

const broken = {
  'Prowler failing': [{ STUB_EXIT: '1' }, /Prowler exited 1/],
  'Prowler reporting nothing': [
    { STUB_FINDINGS: 'none', STUB_EXIT: '0' },
    /reported nothing/,
  ],
  'Prowler reporting an empty list': [
    { STUB_FINDINGS: '0', STUB_EXIT: '0' },
    /reported nothing/,
  ],
  'an error the expected list does not name': [
    {
      STUB_LOG: logLine(
        'ERROR',
        'service',
        'storage API has not been used in project heisreal-dev before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/storage.googleapis.com/overview?project=heisreal-dev then retry.',
      ),
    },
    /logged 1 problem/,
  ],
  // Prowler 5.55 logs a bucket IAM policy it could not read as a warning, not an error, and reports
  // that bucket's public access as MANUAL: the run must not pass with it unchecked.
  'a bucket policy that could not be read, logged as a warning': [
    {
      STUB_LOG: logLine(
        'WARNING',
        'cloudstorage_service',
        'Could not read the IAM policy of bucket heisreal-dev-posture: HttpError[30]: <HttpError 403 when requesting https://storage.googleapis.com/storage/v1/b/heisreal-dev-posture/iam?alt=json returned \\"Permission storage.buckets.getIamPolicy denied\\">',
      ),
    },
    /logged 1 problem/,
  ],
  'a warning, even when LOG_LEVEL in the environment asks for errors only': [
    {
      LOG_LEVEL: 'ERROR',
      STUB_LOG: logLine(
        'WARNING',
        'cloudstorage_service',
        'Project heisreal-dev is protected by VPC Service Controls for Cloud Storage API.',
      ),
    },
    /logged 1 problem/,
  ],
  'a bucket whose public access could not be checked (MANUAL)': [
    { STUB_MANUAL: 'cloudstorage_bucket_public_access' },
    /1 result\(s\) could not be checked/,
  ],
  'Access Approval settings that could not be read (MANUAL)': [
    { STUB_MANUAL: 'iam_account_access_approval_enabled' },
    /1 result\(s\) could not be checked/,
  ],
  'a VM boot disk that could not be read (MANUAL)': [
    { STUB_MANUAL: 'compute_instance_emerging_threat_image' },
    /1 result\(s\) could not be checked/,
  ],
  // Organisation policy refuses locations outside the UK; London is ours, so a refusal there means
  // GKE clusters were not listed.
  'a location refusal in London, where our cluster is': [
    {
      STUB_LOG: logLine(
        'ERROR',
        'gke_service',
        `global -- HttpError[47]: <HttpError 403 when requesting https://container.googleapis.com/v1beta1/projects/heisreal-dev/locations/europe-west2/clusters?alt=json returned "Permission denied on 'locations/europe-west2' (or it may not exist).". Details: "[{'@type': 'type.googleapis.com/google.rpc.ErrorInfo', 'reason': 'LOCATION_POLICY_VIOLATED', 'domain': 'googleapis.com', 'metadata': {'location': 'europe-west2', 'service': 'container.googleapis.com'}}]">`,
      ),
    },
    /logged 1 problem/,
  ],
  'a location refusal from another API': [
    {
      STUB_LOG: logLine(
        'ERROR',
        'compute_service',
        `HttpError[60]: <HttpError 403 when requesting https://compute.googleapis.com/compute/v1/projects/heisreal-dev/zones/me-central2-a/instances?alt=json returned "Permission denied on 'locations/me-central2-a'". Details: "[{'reason': 'LOCATION_POLICY_VIOLATED', 'metadata': {'location': 'me-central2-a', 'service': 'compute.googleapis.com'}}]">`,
      ),
    },
    /logged 1 problem/,
  ],
  'an organisation log sink read failing for a reason other than permission': [
    {
      STUB_LOG: logLine(
        'ERROR',
        'logging_service',
        'HttpError[57]: <HttpError 500 when requesting https://logging.googleapis.com/v2/organizations/100000000001/sinks?alt=json returned \\"Internal error\\">',
      ),
    },
    /logged 1 problem/,
  ],
  'an upload that fails': [{ STUB_UPLOAD: 'fail' }, /could not be uploaded/],
};
for (const [name, [overrides, message]] of Object.entries(broken)) {
  test(`fails the run on ${name}, without printing findings`, () => {
    const r = run('scan', overrides);
    assert.equal(r.status, 1, r.log);
    assert.match(r.summary, message);
    assert.match(r.log, /::error::/);
    assert.doesNotMatch(r.log + r.summary, new RegExp(PRIVATE));
  });
}

test('the results are uploaded even when the scan broke, to read why', () => {
  const r = run('scan', { STUB_EXIT: '1' });
  assert.match(r.url, /heisreal-dev-posture\/run-1\.tar\.gz$/);
});

test('errors the expected list names, such as an API we do not use, pass the run', () => {
  const r = run('scan', {
    STUB_LOG: [
      logLine(
        'ERROR',
        'service',
        'sqladmin API has not been used in project heisreal-dev before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/sqladmin.googleapis.com/overview?project=heisreal-dev then retry.',
      ),
      logLine(
        'ERROR',
        'logging_service',
        `HttpError[57]: <HttpError 403 when requesting https://logging.googleapis.com/v2/organizations/100000000001/sinks?alt=json returned "Permission 'logging.sinks.list' denied on resource '//logging.googleapis.com/organizations/100000000001' (or it may not exist).">`,
      ),
      logLine(
        'ERROR',
        'gcp_provider',
        'HttpError[865]: The caller does not have permission to get Organizations display name.',
      ),
      logLine(
        'ERROR',
        'gke_service',
        `global -- HttpError[47]: <HttpError 403 when requesting https://container.googleapis.com/v1beta1/projects/heisreal-dev/locations/me-central2-b/clusters?alt=json returned "Permission denied on 'locations/me-central2-b' (or it may not exist).". Details: "[{'@type': 'type.googleapis.com/google.rpc.ErrorInfo', 'reason': 'LOCATION_POLICY_VIOLATED', 'domain': 'googleapis.com', 'metadata': {'consumer': 'projects/100000000002', 'location': 'me-central2-b', 'service': 'container.googleapis.com'}}]">`,
      ),
      logLine(
        'ERROR',
        'iam_service',
        'global -- HttpError[140]: <HttpError 400 when requesting https://iam.googleapis.com/v1/projects/100000000002/locations/global/workloadIdentityPools/heisreal-dev.svc.id.goog/providers?alt=json returned "RPC Method ListWorkloadIdentityPoolProviders is not supported on resource projects/100000000002/locations/global/workloadIdentityPools/heisreal-dev.svc.id.goog">',
      ),
      logLine(
        'WARNING',
        'http',
        'Encountered 403 Forbidden with reason "PERMISSION_DENIED"',
      ),
      // Below the warning level the scan reads: not a failed read.
      logLine('INFO', 'gcp_provider', 'Instantiating GCP Provider ...'),
    ].join('\n'),
  });
  assert.equal(r.status, 0, r.log);
});

test('reads Prowler warnings, not only errors', () => {
  const r = run('scan');
  assert.match(r.args, /--log-level WARNING/);
});

test('a MANUAL result that asks a person to judge, not a failed read, passes the run', () => {
  const r = run('scan', {
    STUB_MANUAL: 'compute_instance_single_network_interface',
  });
  assert.equal(r.status, 0, r.log);
});

// The checks the mute file and the exclusions name, as tools/prowler spells them.
const named = [
  ...readFileSync(join(repo, 'tools/prowler/mutelist.yaml'), 'utf8').matchAll(
    /^ {8}'([a-z0-9_]+)':$/gm,
  ),
].map(([, n]) => n);
const listed = (file) =>
  readFileSync(join(repo, 'tools/prowler', file), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'));
const excluded = [
  ...listed('excluded-checks.txt'),
  ...listed('judgement-checks.txt'),
];

test('check passes when Prowler knows every muted and excluded check', () => {
  assert.ok(named.length > 0);
  const checks = [...named, ...excluded].map((n) => `"${n}"`).join(',');
  assert.equal(run('check', { STUB_CHECKS: checks }).status, 0);
});

test('check fails when an update renamed a check whose MANUAL result is a judgement', () => {
  const judgement = listed('judgement-checks.txt');
  const checks = [...named, ...excluded.filter((n) => !judgement.includes(n))]
    .map((n) => `"${n}"`)
    .join(',');
  const r = run('check', { STUB_CHECKS: checks });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`Unknown Prowler check: ${judgement[0]}`));
});

test('check fails when an update renamed a muted check', () => {
  const checks = [...named.slice(1), ...excluded]
    .map((n) => `"${n}"`)
    .join(',');
  const r = run('check', { STUB_CHECKS: checks });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`Unknown Prowler check: ${named[0]}`));
});

const missing = (parent, name) =>
  `${parent} 1.0 requires ${name}, which is not installed.`;
const install = (overrides) => run('install', overrides);

test('install passes when only the packages we leave out are missing', () => {
  const lines = listed('overrides.txt').map((l) =>
    missing('prowler', l.split(' ')[0]),
  );
  assert.ok(lines.length > 0);
  assert.equal(install({ STUB_PIP_CHECK: lines.join('\n') }).status, 0);
  assert.equal(install().status, 0);
});

for (const [name, line] of [
  ['another package is missing', missing('prowler', 'boto3')],
  ['another package needs one we leave out', missing('stackit-core', 'numpy')],
  ['a version does not match', 'prowler 1.0 has requirement six==2, but 1.'],
]) {
  test(`install fails when ${name}`, () => {
    const allowed = missing('prowler', 'oci');
    const r = install({ STUB_PIP_CHECK: `${allowed}\n${line}` });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(line));
    assert.ok(!r.stderr.includes(allowed));
  });
}

test('install fails when pip also warns that it could not read a package', () => {
  const warning = 'WARNING: Error parsing dependencies of broken: ???';
  const r = install({
    STUB_PIP_CHECK: missing('prowler', 'oci'),
    STUB_PIP_WARNING: warning,
  });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(warning));
});

test('install fails when pip check breaks without saying why', () => {
  const r = install({ STUB_PIP_EXIT: '2' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /pip check failed: no output/);
});

// A mute must still let a new case of the same fault through: another account, key or bucket.
// Prowler matches each Resources pattern against the finding's resource name with re.search, '*'
// standing for '.*' (prowler/lib/mutelist/mutelist.py, is_item_matched).
const mutelist = parse(
  readFileSync(join(repo, 'tools/prowler/mutelist.yaml'), 'utf8'),
).Mutelist.Accounts;
const mutes = mutelist['heisreal-dev'].Checks;
const isMuted = (check, resource) =>
  (mutes[check]?.Resources ?? []).some((pattern) =>
    new RegExp(pattern.replaceAll('*', '.*')).test(resource),
  );
const account = (name) =>
  `projects/heisreal-dev/serviceAccounts/${name}@heisreal-dev.iam.gserviceaccount.com`;

// Per check: the resource names a new case of the same fault would carry. Every muted check needs
// a row, so a new mute has to answer the question.
const newCases = {
  iam_sa_no_administrative_privileges: [
    account('ci-new'),
    account('tf-deployer-2'),
  ],
  iam_service_account_unused: [
    account('ci-new'),
    `${account('ci-image-pusher')}x`,
  ],
  cloudstorage_bucket_versioning_enabled: [
    'heisreal-dev-new',
    'heisreal-dev-db-backups-2',
  ],
  cloudstorage_bucket_sufficient_retention_period: [
    'heisreal-dev-new',
    'xheisreal-dev-tfstate',
  ],
  cloudstorage_bucket_lifecycle_management_enabled: [
    'heisreal-dev-new',
    'heisreal-dev-worker-certificates-old',
  ],
};
// Prowler gives these findings a resource name a new case shares, so no mute of them can tell a
// new case from the one we accept: one finding for the role however many accounts hold it, one for
// the project, and a key's short name whatever its key ring.
const sharedNames = {
  iam_no_service_roles_at_project_level: 'roles/iam.serviceAccountUser',
  iam_role_sa_enforce_separation_of_duties: 'He Is Real dev',
  kms_key_rotation_enabled: 'shell-ca',
  kms_key_rotation_max_90_days: 'worker-ca',
};

test('mutes apply to heisreal-dev alone', () => {
  assert.deepEqual(Object.keys(mutelist), ['heisreal-dev']);
});

test('every mute names whole resources, anchored', () => {
  for (const [check, { Regions, Resources }] of Object.entries(mutes)) {
    assert.deepEqual(Regions, ['*'], check);
    for (const pattern of Resources)
      assert.match(pattern, /^\^[^*]+\$$/, `${check}: ${pattern}`);
  }
});

test('a new account, key or bucket with a muted fault is still reported', () => {
  assert.deepEqual(Object.keys(mutes).sort(), Object.keys(newCases).sort());
  for (const [check, resources] of Object.entries(newCases))
    for (const resource of resources)
      assert.equal(isMuted(check, resource), false, `${check}: ${resource}`);
});

test('a finding a second holder or key would share is never muted', () => {
  for (const [check, resource] of Object.entries(sharedNames))
    assert.equal(isMuted(check, resource), false, check);
});

test('the accepted cases stay muted', () => {
  assert.ok(
    isMuted('iam_sa_no_administrative_privileges', account('tf-deployer')),
  );
  assert.ok(isMuted('iam_service_account_unused', account('ci-image-pusher')));
  assert.ok(
    isMuted(
      'cloudstorage_bucket_versioning_enabled',
      'heisreal-dev-db-backups',
    ),
  );
});

test('usage without a command', () => {
  const r = spawnSync('bash', [script], { encoding: 'utf8' });
  assert.equal(r.status, 64);
});
