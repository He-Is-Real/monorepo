// tools/scripts/worker-pending.sh lists the worker machines worker-enrol refused (CWA-23, CWA-8q):
// one entry per name and key, newest first, with the key's fingerprint as the machine's screen
// shows it and the OpenTofu line to add, and the reminder to match the screen first. A machine
// already in main.tf with that key is told to wait for the apply. gcloud is a stub on the
// script's PATH that answers recorded log entries, so nothing reaches Google.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../worker-pending.sh', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'worker-pending-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const sha = (text) => createHash('sha256').update(text).digest('hex');
const refusal = (machine, key, timestamp, reason = 'name_not_listed') => ({
  timestamp,
  jsonPayload: { step: 'enrolment_refused', reason, machine, key_sha256: key },
});

function runWith(entries, args = [], env = {}) {
  const bin = mkdtempSync(join(work, 'bin-'));
  const calls = join(bin, 'calls');
  writeFileSync(join(bin, 'entries.json'), JSON.stringify(entries));
  writeFileSync(
    join(bin, 'gcloud'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${calls}"\ncat "${join(bin, 'entries.json')}"\n`,
  );
  chmodSync(join(bin, 'gcloud'), 0o755);
  const res = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  let gcloud = '';
  try {
    gcloud = readFileSync(calls, 'utf8');
  } catch {
    // never called
  }
  return { ...res, gcloud };
}

test('prints each refused machine once, newest first, with its fingerprint, the line to add and the reminder', () => {
  const a = sha('key a');
  const b = sha('key b');
  const res = runWith([
    refusal('cw-aaaaaaaaaaaa', a, '2026-12-07T18:00:00Z'),
    refusal('cw-aaaaaaaaaaaa', a, '2026-12-07T18:05:00Z'),
    refusal('cw-bbbbbbbbbbbb', b, '2026-12-07T18:10:00Z', 'key_not_listed'),
  ]);
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout;
  assert.ok(out.indexOf('cw-bbbbbbbbbbbb') < out.indexOf('cw-aaaaaaaaaaaa'));
  assert.match(
    out,
    new RegExp(
      `cw-aaaaaaaaaaaa   key ${a.slice(0, 32).replace(/(.{4})(?=.)/g, '$1 ')}`,
    ),
  );
  assert.match(out, /last asked 2026-12-07 18:05 UTC, refused 2 times/);
  assert.match(
    out,
    /"cw-aaaaaaaaaaaa" = \{ public_key = "<the key from the machine's screen>" \}/,
  );
  assert.match(out, /check its screen shows the same name and key fingerprint/);
  // Only the refusals an OpenTofu line answers, from worker-enrol, in dev.
  assert.match(res.gcloud, /service_name="worker-enrol"/);
  assert.match(
    res.gcloud,
    /jsonPayload.reason="name_not_listed" OR jsonPayload.reason="key_not_listed"/,
  );
  assert.match(res.gcloud, /--project heisreal-dev --freshness 7d/);
});

test('ignores entries whose name or key is not well formed (anyone can send anything)', () => {
  const res = runWith([
    refusal('$(reboot)', sha('x'), '2026-12-07T18:00:00Z'),
    refusal('cw-cccccccccccc', 'not-a-hash', '2026-12-07T18:00:00Z'),
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /No refused machines in the last 7 days/);
});

test('says when a refused machine is already in main.tf with that key: only the apply is missing', () => {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const tf = join(work, 'main.tf');
  writeFileSync(
    tf,
    `    machines = {\n      "cw-dddddddddddd" = { public_key = "${der.toString('base64')}" }\n    }\n`,
  );
  const res = runWith(
    [refusal('cw-dddddddddddd', sha(der), '2026-12-07T18:00:00Z')],
    [],
    { WORKER_PENDING_MAIN_TF: tf },
  );
  assert.match(res.stdout, /Already in main.tf with this key/);
  assert.doesNotMatch(res.stdout, /The line to add/);
});

test('reads at most 30 days back', () => {
  const res = runWith([], ['--days', '31']);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--days takes a whole number from 1 to 30/);
  const ok = runWith([], ['--days', '30']);
  assert.match(ok.gcloud, /--freshness 30d/);
});
