// infra/worker-os/rootfs/usr/libexec/worker-os/shell-session is sshd's ForceCommand for every
// shell: it writes one journal line naming who opened the session (the certificate's key id, the
// developer's email, and its serial) and, for a command given on the ssh line, the whole command,
// then runs the command or a login shell with who and serial in its environment (CWA-8l). The real
// script runs unchanged on a throwaway machine (./worker-machine.mjs); sshd's record of how the
// session was opened ($SSH_USER_AUTH) holds a real shell certificate
// (fixtures/worker-machine/shell-certificate.pub: key id developer@example.org, serial 4242), and
// the journal is a stand-in `logger` that records each line. The login session number comes from a
// stand-in `cat` that answers 17 for /proc/self/sessionid, or fails as on a kernel without
// auditing, and passes every other file to the real cat. Skipped where Podman is not installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  inRepo,
  put,
  runOnMachine,
  skip,
  workFolder,
} from './worker-machine.mjs';

const work = workFolder('worker-shell-session');
const certificate = readFileSync(
  inRepo('tools/scripts/tests/fixtures/worker-machine/shell-certificate.pub'),
  'utf8',
).trim();
const stubs = join(work, 'stubs');
put(join(stubs, 'logger'), '#!/bin/sh\necho "$*" >>/report/journal\n', 0o755);
put(
  join(stubs, 'cat'),
  `#!/bin/sh
if [ "$*" = /proc/self/sessionid ]; then
  [ -z "$STUB_NO_SESSIONID" ] || { echo "cat: /proc/self/sessionid: No such file or directory" >&2; exit 1; }
  echo 17
  exit 0
fi
exec /bin/cat "$@"
`,
  0o755,
);

let n = 0;
/** A session sshd opened with auth (the text of $SSH_USER_AUTH; none when undefined). */
async function session({ auth, command, input, env: more = {} } = {}) {
  const dir = join(work, `session-${(n += 1)}`);
  const report = join(dir, 'report');
  mkdirSync(report, { recursive: true });
  const mounts = { '/report': report };
  const env = { ...more };
  if (auth !== undefined) {
    put(join(dir, 'auth/info'), auth);
    mounts['/run/sshd-auth'] = `${join(dir, 'auth')}:ro`;
    env.SSH_USER_AUTH = '/run/sshd-auth/info';
  }
  if (command !== undefined) env.SSH_ORIGINAL_COMMAND = command;
  const r = await runOnMachine({
    script: 'infra/worker-os/rootfs/usr/libexec/worker-os/shell-session',
    installed: '/usr/libexec/worker-os/shell-session',
    stubs,
    mounts,
    env,
    input,
  });
  const journal = join(report, 'journal');
  return {
    ...r,
    journal: existsSync(journal) ? readFileSync(journal, 'utf8') : '',
  };
}

const signedIn = `publickey ${certificate}\n`;

test(
  'a command on the ssh line is logged in full with who ran it, then run, its output and exit code coming back (CWA-8l)',
  { skip },
  async () => {
    const command = 'echo "$WORKER_SHELL_WHO $WORKER_SHELL_SERIAL"; exit 3';
    const r = await session({ auth: signedIn, command });
    assert.match(
      r.journal,
      new RegExp(
        `^-t worker-shell -p authpriv\\.notice -- session 17: developer@example\\.org \\(serial 4242\\) runs: ${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n$`,
      ),
    );
    assert.equal(r.stdout, 'developer@example.org 4242\n');
    assert.equal(r.status, 3);
  },
);

test(
  'with no command, logs that a shell opened and for whom, then gives a login shell (CWA-8l)',
  { skip },
  async () => {
    const r = await session({
      auth: `keyboard-interactive\n${signedIn}`,
      input:
        'echo "$WORKER_SHELL_WHO $WORKER_SHELL_SERIAL"; shopt -q login_shell && echo login\n',
    });
    assert.match(
      r.journal,
      /^-t worker-shell -p authpriv\.notice -- session 17: shell opened for developer@example\.org \(serial 4242\)\n$/,
    );
    assert.equal(r.stdout, 'developer@example.org 4242\nlogin\n');
    assert.equal(r.status, 0);
  },
);

// A session sshd did not record as opened with a certificate is still logged, as unknown.
for (const [what, auth] of [
  ['no record of how the session opened', undefined],
  ['a record with no public key', 'password\n'],
  [
    'a plain key, not a certificate',
    'publickey ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINotACertificateAtAllJustAPlainKeyAAAA\n',
  ],
]) {
  test(
    `with ${what}, still logs the command, naming the user unknown (CWA-8l)`,
    { skip },
    async () => {
      const r = await session({
        auth,
        command: 'echo "$WORKER_SHELL_WHO $WORKER_SHELL_SERIAL"',
      });
      assert.match(
        r.journal,
        /^-t worker-shell -p authpriv\.notice -- session 17: unknown \(serial unknown\) runs: echo "\$WORKER_SHELL_WHO \$WORKER_SHELL_SERIAL"\n$/,
      );
      assert.equal(r.stdout, 'unknown unknown\n');
      assert.equal(r.status, 0);
    },
  );
}

test(
  'when the login session number cannot be read (a kernel without auditing), logs the session as unknown and still runs the command (CWA-8l)',
  { skip },
  async () => {
    const r = await session({
      auth: signedIn,
      command: 'echo ran',
      env: { STUB_NO_SESSIONID: '1' },
    });
    assert.equal(
      r.journal,
      '-t worker-shell -p authpriv.notice -- session unknown: developer@example.org (serial 4242) runs: echo ran\n',
    );
    assert.equal(r.stdout, 'ran\n');
    assert.equal(r.stderr, '');
    assert.equal(r.status, 0);
  },
);
