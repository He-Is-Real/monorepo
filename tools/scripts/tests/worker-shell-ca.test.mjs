// infra/worker-os/rootfs/usr/libexec/worker-os/shell-ca picks the shell-ca this machine trusts:
// only the one of the environment the machine enrolled in (/var/lib/worker-identity/environment),
// from the public halves the image carries. sshd runs it before it starts, so any doubt stops sshd
// and nobody gets a shell (CWA-5). The real script runs unchanged on a throwaway machine
// (./worker-machine.mjs) with the image's real public halves and the machine's identity folder and
// /run/worker-shell as folders of the test's own. Skipped where Podman is not installed.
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

let n = 0;
/**
 * A machine whose enrolment wrote environment (no file when undefined) and a machine key (unless
 * key is false), with the image's public halves, or cas (a folder here) in their place.
 * selinux: SELinux looks enforcing (/sys/fs/selinux/enforce); restorecon: a stand-in restorecon
 * that records what it was asked to relabel.
 */
function machine({
  environment,
  key = true,
  cas = `${inRepo(CAS)}`,
  selinux = false,
  restorecon = false,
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
  if (selinux) {
    // The container hides /sys/fs/selinux; a folder of ours takes /sys/fs's place, with
    // SELinux's switch in it and room for the cgroup mount.
    const fs = join(dir, 'sys-fs');
    put(join(fs, 'selinux/enforce'), '1\n');
    mkdirSync(join(fs, 'cgroup'));
    mounts['/sys/fs'] = fs;
    podmanOptions.push('--security-opt', 'unmask=/sys/fs/selinux');
  }
  if (restorecon) {
    stubs = join(dir, 'stubs');
    put(
      join(stubs, 'restorecon'),
      '#!/bin/sh\necho "$*" >>/report/restorecon\n',
      0o755,
    );
  }
  const r = runOnMachine({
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
  () => {
    const r = machine({ environment: 'dev\n' });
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
  () => {
    const cas = join(work, 'both-cas');
    put(join(cas, 'dev.pub'), devCa);
    put(join(cas, 'prod.pub'), 'ecdsa-sha2-nistp256 AAAAprod shell-ca prod\n');
    const r = machine({ environment: ' prod \n', cas });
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
  test(`refuses ${what}: no shell (CWA-5)`, { skip }, () => {
    const r = machine({ environment });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, says);
    assert.deepEqual(r.written, []);
  });
}

test(
  'refuses a machine whose enrolment wrote no environment: no shell (CWA-5)',
  { skip },
  () => {
    const r = machine();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /environment: No such file or directory/);
    assert.deepEqual(r.written, []);
  },
);

test('refuses an empty public half: no shell (CWA-5)', { skip }, () => {
  const cas = join(work, 'empty-ca');
  put(join(cas, 'dev.pub'), '');
  const r = machine({ environment: 'dev\n', cas });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this image has no shell-ca for dev yet; no shell/);
  assert.deepEqual(r.written, []);
});

test(
  'refuses a machine with no machine key yet (sshd would have no host key): no shell',
  { skip },
  () => {
    const r = machine({ environment: 'dev\n', key: false });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /no machine key yet \(\/var\/lib\/worker-identity\/machine-key\.pem\); no shell/,
    );
    assert.deepEqual(r.written, []);
  },
);

test(
  'with SELinux enforcing and no restorecon, a host key or copy without the type sshd may read stops sshd: no shell',
  { skip },
  () => {
    const r = machine({ environment: 'dev\n', selinux: true });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /no restorecon; checking the files' SELinux types as they are/,
    );
    assert.match(
      r.stderr,
      /\/var\/lib\/worker-identity\/machine-key\.pem has SELinux type .*, not sshd_key_t; sshd could not read it; no shell/,
    );
  },
);

test(
  'with SELinux enforcing, relabels the host key and the copy at every start, then still checks their types: no shell when they are wrong',
  { skip },
  () => {
    const r = machine({
      environment: 'dev\n',
      selinux: true,
      restorecon: true,
    });
    assert.equal(
      r.restorecon,
      '/var/lib/worker-identity/machine-key.pem /run/worker-shell/shell-ca.pub\n',
    );
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stderr, /no restorecon/);
    assert.match(r.stderr, /not sshd_key_t; sshd could not read it; no shell/);
  },
);
