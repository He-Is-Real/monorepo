// The worker image's `worker-identity` command (infra/worker-os/rootfs/usr/bin/worker-identity):
// with no argument it shows the screen text again; `worker-identity qr` shows the QR code of the
// machine's OpenTofu line alone, but only when the console's text is small enough for all of it
// (CWA-8q, CWA-37). The Pi's 800 by 480 screen holds 50 by 15 cells in the large text and 100 by
// 30 after Ctrl and minus; the code is 53 by 27 plus a line. `stty` is a stub on the command's
// PATH that answers the console's size, so no terminal is needed. The command runs in bash, as
// on the machine (/bin/sh is bash in Fedora), and BASH_ENV passes through, so the CRAP report can
// trace it (tools/scripts/crap-report.mjs, "Bash").
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const command = fileURLToPath(
  new URL(
    '../../../infra/worker-os/rootfs/usr/bin/worker-identity',
    import.meta.url,
  ),
);
const work = mkdtempSync(join(tmpdir(), 'worker-identity-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const traced = process.env.BASH_ENV ? { BASH_ENV: process.env.BASH_ENV } : {};
const run = join(work, 'run');
const bin = join(work, 'bin');
mkdirSync(run);
mkdirSync(bin);
// A QR code as qrencode draws it for a P-256 key's line: 53 columns by 27 lines.
const code = Array.from({ length: 27 }, () => '█'.repeat(53)).join('\n');
const qr = `${code}\ncw-3c970e1f22a4  Key 1a2b 3c4d\n`;
writeFileSync(join(run, 'qr.txt'), qr);
writeFileSync(join(run, 'screen.txt'), 'Worker machine cw-3c970e1f22a4\n');

function worker(args, size) {
  writeFileSync(join(bin, 'stty'), `#!/bin/sh\necho "${size}"\n`);
  chmodSync(join(bin, 'stty'), 0o755);
  return spawnSync('bash', [command, ...args], {
    encoding: 'utf8',
    env: { ...traced, PATH: `${bin}:/usr/bin:/bin`, WORKER_IDENTITY_RUN: run },
  });
}

test('shows the screen text again', () => {
  const r = worker([], '15 50');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'Worker machine cw-3c970e1f22a4\n');
});

test('in the large text (50 by 15) it says how to make room instead of a broken QR code', () => {
  const r = worker(['qr'], '15 50');
  assert.equal(r.status, 1);
  assert.equal(
    r.stdout,
    'The QR code needs 53 columns by 29 lines; the screen has 50 by 15.\n' +
      'Press Ctrl and minus (smaller text), then type worker-identity qr again.\n',
  );
});

test('in the small text (100 by 30) it clears the screen and shows the QR code alone, with the name and key', () => {
  const r = worker(['qr'], '30 100');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `\x1b[H\x1b[2J${qr}`);
});

test('before the agent has written it, says where to look', () => {
  const empty = join(work, 'empty');
  mkdirSync(empty);
  const r = spawnSync('bash', [command, 'qr'], {
    encoding: 'utf8',
    env: { ...traced, PATH: '/usr/bin:/bin', WORKER_IDENTITY_RUN: empty },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no QR code yet; see: journalctl/);
});
