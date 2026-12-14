// infra/worker-os/rootfs/usr/libexec/worker-os/shell-ca picks the shell-ca this machine trusts:
// only the one of the environment the machine enrolled in (/var/lib/worker-identity/environment),
// from the public halves the image carries. sshd runs it before it starts, so any doubt stops sshd
// and nobody gets a shell (CWA-5). The real script runs unchanged on a throwaway machine
// (./worker-machine.mjs) with the image's real public halves and the machine's identity folder and
// /run/worker-shell as folders of the test's own. A container has no SELinux labels, so with
// SELinux made to look enforcing a stand-in `stat` reports each file's type from /report/types
// (`<path> <type>` lines; a stand-in `restorecon` rewrites that file as a relabel would); the
// script's own comparison and refusal are real. Skipped where Podman is not installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  inRepo,
  put,
  runOnMachine,
  skip,
  workFolder,
} from './worker-machine.mjs';

const work = workFolder('worker-shell-ca');
const CAS = 'infra/worker-os/rootfs/usr/lib/worker-os/shell-ca';
const devCa = readFileSync(inRepo(`${CAS}/dev.pub`), 'utf8');

const KEY = '/var/lib/worker-identity/machine-key.pem';
const COPY = '/run/worker-shell/shell-ca.pub';
const label = (type) => `system_u:object_r:${type}:s0`;

/**
 * A stand-in stat: `stat -c %C <file>` gives the type /report/types names for the file (no line:
 * fails, as stat does for a file it cannot label); anything else is the real stat.
 */
const STAT = `#!/bin/sh
if [ "$1" = -c ] && [ "$2" = %C ] && [ $# -eq 3 ]; then
  type=$(awk -v f="$3" '$1 == f { print $2 }' /report/types 2>/dev/null)
  [ -n "$type" ] || { echo "stat: cannot read the context of $3" >&2; exit 1; }
  echo "${label('$type')}"
  exit 0
fi
exec /usr/bin/stat "$@"
`;

let n = 0;
/**
 * A machine whose enrolment wrote environment (no file when undefined) and a machine key (unless
 * key is false), with the image's public halves, or cas (a folder here) in their place.
 * types: SELinux looks enforcing (/sys/fs/selinux/enforce) and the files have these types
 * ({ [path]: type }); relabel: a stand-in restorecon that records what it was asked to relabel
 * and gives those files these types.
 */
async function machine({
  environment,
  key = true,
  cas = `${inRepo(CAS)}`,
  types,
  relabel,
} = {}) {
  const dir = join(work, `machine-${(n += 1)}`);
  const identity = join(dir, 'identity');
  const run = join(dir, 'run');
  const report = join(dir, 'report');
  for (const p of [identity, run, report]) mkdirSync(p, { recursive: true });
  if (environment !== undefined)
    put(join(identity, 'environment'), environment);
  if (key) put(join(identity, 'machine-key.pem'), 'a machine key\n', 0o600);
  const mounts = {
    '/var/lib/worker-identity': identity,
    '/usr/lib/worker-os/shell-ca': `${cas}:ro`,
    '/run/worker-shell': run,
    '/report': report,
  };
  const podmanOptions = [];
  let stubs;
  const lines = (t) =>
    Object.entries(t)
      .map(([f, type]) => `${f} ${type}\n`)
      .join('');
  if (types) {
    // The container hides /sys/fs/selinux; a folder of ours takes /sys/fs's place, with
    // SELinux's switch in it and room for the cgroup mount.
    const fs = join(dir, 'sys-fs');
    put(join(fs, 'selinux/enforce'), '1\n');
    mkdirSync(join(fs, 'cgroup'));
    mounts['/sys/fs'] = fs;
    podmanOptions.push('--security-opt', 'unmask=/sys/fs/selinux');
    stubs = join(dir, 'stubs');
    put(join(report, 'types'), lines(types));
    put(join(stubs, 'stat'), STAT, 0o755);
  }
  if (relabel) {
    put(join(report, 'relabelled'), lines(relabel));
    put(
      join(stubs, 'restorecon'),
      '#!/bin/sh\necho "$*" >>/report/restorecon\ncp /report/relabelled /report/types\n',
      0o755,
    );
  }
  const r = await runOnMachine({
    script: 'infra/worker-os/rootfs/usr/libexec/worker-os/shell-ca',
    installed: '/usr/libexec/worker-os/shell-ca',
    mounts,
    stubs,
    podmanOptions,
  });
  const ca = join(run, 'shell-ca.pub');
  const restored = join(report, 'restorecon');
  return {
    ...r,
    written: readdirSync(run),
    ca: existsSync(ca) ? readFileSync(ca, 'utf8') : undefined,
    caMode: existsSync(ca) ? statSync(ca).mode & 0o777 : undefined,
    restorecon: existsSync(restored) ? readFileSync(restored, 'utf8') : '',
  };
}

test(
  "a machine enrolled in dev trusts dev's shell-ca: sshd gets a copy anyone may read (CWA-5)",
  { skip },
  async () => {
    const r = await machine({ environment: 'dev\n' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.deepEqual(r.written, ['shell-ca.pub']);
    assert.equal(r.ca, devCa);
    assert.equal(r.caMode, 0o644);
  },
);

test(
  "a machine enrolled in prod trusts prod's shell-ca, not dev's (CWA-5)",
  { skip },
  async () => {
    const cas = join(work, 'both-cas');
    put(join(cas, 'dev.pub'), devCa);
    put(join(cas, 'prod.pub'), 'ecdsa-sha2-nistp256 AAAAprod shell-ca prod\n');
    const r = await machine({ environment: ' prod \n', cas });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.ca, 'ecdsa-sha2-nistp256 AAAAprod shell-ca prod\n');
  },
);

// Any doubt about the environment stops sshd: no shell, and nothing for sshd to trust.
const REFUSED = [
  [
    'an unknown environment',
    'staging\n',
    /unknown environment in \/var\/lib\/worker-identity\/environment; no shell/,
  ],
  ['an empty environment file', '', /unknown environment/],
  ['a path for an environment', '../dev\n', /unknown environment/],
  ['two environments', 'dev\nprod\n', /unknown environment/],
  [
    'an environment whose public half the image does not carry (prod, before its shell-ca exists)',
    'prod\n',
    /this image has no shell-ca for prod yet; no shell/,
  ],
];
for (const [what, environment, says] of REFUSED) {
  test(`refuses ${what}: no shell (CWA-5)`, { skip }, async () => {
    const r = await machine({ environment });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, says);
    assert.deepEqual(r.written, []);
  });
}

test(
  'refuses a machine whose enrolment wrote no environment: no shell (CWA-5)',
  { skip },
  async () => {
    const r = await machine();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /environment: No such file or directory/);
    assert.deepEqual(r.written, []);
  },
);

test('refuses an empty public half: no shell (CWA-5)', { skip }, async () => {
  const cas = join(work, 'empty-ca');
  put(join(cas, 'dev.pub'), '');
  const r = await machine({ environment: 'dev\n', cas });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this image has no shell-ca for dev yet; no shell/);
  assert.deepEqual(r.written, []);
});

test(
  'refuses a machine with no machine key yet (sshd would have no host key): no shell',
  { skip },
  async () => {
    const r = await machine({ environment: 'dev\n', key: false });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /no machine key yet \(\/var\/lib\/worker-identity\/machine-key\.pem\); no shell/,
    );
    assert.deepEqual(r.written, []);
  },
);

const NO_RESTORECON =
  "worker-shell: no restorecon; checking the files' SELinux types as they are\n";

test(
  'with SELinux enforcing and no restorecon, a host key and copy both of the type sshd may read start sshd (CWA-5)',
  { skip },
  async () => {
    const r = await machine({
      environment: 'dev\n',
      types: { [KEY]: 'sshd_key_t', [COPY]: 'sshd_key_t' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, NO_RESTORECON);
    assert.equal(r.ca, devCa);
  },
);

for (const [what, types, file, type] of [
  [
    'a host key without the type sshd may read',
    { [KEY]: 'var_lib_t', [COPY]: 'sshd_key_t' },
    KEY,
    'var_lib_t',
  ],
  [
    'a shell-ca copy without the type sshd may read',
    { [KEY]: 'sshd_key_t', [COPY]: 'var_run_t' },
    COPY,
    'var_run_t',
  ],
  ['a host key whose type cannot be read', { [COPY]: 'sshd_key_t' }, KEY, ''],
]) {
  test(
    `with SELinux enforcing and no restorecon, ${what} stops sshd: no shell (CWA-5)`,
    { skip },
    async () => {
      const r = await machine({ environment: 'dev\n', types });
      assert.equal(r.status, 1);
      assert.equal(
        r.stderr.replace(/^stat: .*\n/m, ''),
        `${NO_RESTORECON}worker-shell: ${file} has SELinux type ${type || 'unknown'}, not sshd_key_t; sshd could not read it; no shell\n`,
      );
    },
  );
}

test(
  'with SELinux enforcing, relabels the host key and the copy at every start, then checks the types they got: sshd starts (CWA-5)',
  { skip },
  async () => {
    const r = await machine({
      environment: 'dev\n',
      types: { [KEY]: 'var_lib_t', [COPY]: 'var_run_t' },
      relabel: { [KEY]: 'sshd_key_t', [COPY]: 'sshd_key_t' },
    });
    assert.equal(r.restorecon, `${KEY} ${COPY}\n`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
  },
);

test(
  'with SELinux enforcing, a copy still of the wrong type after relabelling stops sshd: no shell (CWA-5)',
  { skip },
  async () => {
    const r = await machine({
      environment: 'dev\n',
      types: { [KEY]: 'var_lib_t', [COPY]: 'var_run_t' },
      relabel: { [KEY]: 'sshd_key_t', [COPY]: 'var_run_t' },
    });
    assert.equal(r.restorecon, `${KEY} ${COPY}\n`);
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `worker-shell: ${COPY} has SELinux type var_run_t, not sshd_key_t; sshd could not read it; no shell\n`,
    );
  },
);
