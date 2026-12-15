// A worker machine whose machine key is made again while it runs: sshd, whose host key it is, must
// serve the new one (docs/runbooks/worker-os.md, "Shell"), or a developer, whose worker-shell.sh
// trusts only the key in the machine's OpenTofu line, is refused until the machine restarts. The
// image's own units, sshd settings and scripts run unchanged under a real systemd and sshd on a
// throwaway machine (./worker-machine.mjs), with a shell-ca of the test's own. The machine is
// Debian, not the image's Fedora: both sshd units have KillMode=process, which is what keeps open
// sessions through a restart, and the image's build checks Fedora's. Skipped where Podman is not
// installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bootMachine, inRepo, skip, until } from './worker-machine.mjs';

const ROOTFS = 'infra/worker-os/rootfs';
const IDENTITY = '/var/lib/worker-identity';
const KEY = `${IDENTITY}/machine-key.pem`;

/** The shell's path units the image starts at boot (its Containerfile's `systemctl enable`). */
const enabled = /systemctl enable sshd\.service ([^;]*);/
  .exec(readFileSync(inRepo('infra/worker-os/Containerfile'), 'utf8'))[1]
  .split(/[\s\\]+/)
  .filter((unit) => unit.endsWith('.path'));

test(
  'when the machine key is made again, sshd serves the new one, and a session already open stays open (CWA-21)',
  { skip, timeout: 400_000 },
  async (t) => {
    const { name, exec } = await bootMachine({
      mounts: {
        '/usr/local/lib/systemd/system': `${ROOTFS}/usr/lib/systemd/system`,
        '/usr/libexec/worker-os': `${ROOTFS}/usr/libexec/worker-os`,
        '/usr/lib/worker-os/shell': `${ROOTFS}/usr/lib/worker-os/shell`,
        '/etc/ssh/sshd_config.d/30-worker-shell.conf': `${ROOTFS}/etc/ssh/sshd_config.d/30-worker-shell.conf`,
      },
    });
    const sh = (script) => {
      const r = exec('bash', '-euc', script);
      assert.equal(r.status, 0, `${script}\n${r.stdout}${r.stderr}`);
      return r.stdout.trim();
    };
    /** Makes the key as the certificate agent does: a new file renamed into place. Its public half. */
    const makeKey = () =>
      sh(`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out ${KEY}.tmp 2>/dev/null
          chmod 0600 ${KEY}.tmp; chown worker-identity: ${KEY}.tmp; mv ${KEY}.tmp ${KEY}
          ssh-keygen -y -f ${KEY}`);
    const ssh = (knownHosts, check) => [
      'ssh',
      ...['-F', 'none', '-i', '/root/key', '-o', 'BatchMode=yes'],
      ...['-o', `UserKnownHostsFile=${knownHosts}`],
      ...['-o', `StrictHostKeyChecking=${check}`],
      'developer@127.0.0.1',
    ];
    // A real login that takes any host key and notes it. Not ssh-keyscan: sshd shuts out an
    // address that keeps connecting without logging in.
    const served = () => {
      exec('rm', '-f', '/root/seen');
      exec(...ssh('/root/seen', 'no'), 'true');
      return exec('cat', '/root/seen').stdout.trim().replace(/^\S+ /, '');
    };
    const states = () =>
      exec('systemctl', 'status', '--no-pager', 'sshd.service', ...enabled)
        .stdout;
    const serves = async (key) => {
      await until(() => served() === key, 'sshd serving the key').catch((e) => {
        assert.fail(
          `${e.message}; it serves ${served()}, not ${key}\n${states()}`,
        );
      });
    };
    const trust = (key) => sh(`echo '127.0.0.1 ${key}' >/root/known_hosts`);
    const SSH = ssh('/root/known_hosts', 'yes');

    await until(
      () => exec('systemctl', 'is-active', 'multi-user.target').status === 0,
      'the start of the machine',
    );
    // A shell-ca, a developer's certificate from it, and an enrolled machine.
    sh(`install -d /usr/lib/worker-os/shell-ca
        ssh-keygen -q -t ecdsa -N '' -f /root/ca; cp /root/ca.pub /usr/lib/worker-os/shell-ca/dev.pub
        ssh-keygen -q -t ed25519 -N '' -f /root/key
        ssh-keygen -q -s /root/ca -I developer@example.org -n developer /root/key.pub
        install -d -o worker-identity -m 0700 ${IDENTITY}`);
    const first = makeKey();
    exec('systemctl', 'start', ...enabled);
    sh(`echo dev >${IDENTITY}/environment`);
    await serves(first);

    trust(first);
    const session = spawn('podman', ['exec', '-i', name, ...SSH, 'cat'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => session.kill('SIGKILL'));
    let heard = '';
    session.stdout.on('data', (d) => (heard += d));
    session.stdin.write('before\n');
    await until(() => heard === 'before\n', 'the session opening');

    sh(`rm ${KEY}`);
    const second = makeKey();
    assert.notEqual(second, first);
    await serves(second);

    session.stdin.write('after\n');
    await until(
      () => heard === 'before\nafter\n',
      'the open session answering',
    );
    // A developer who trusts the new key gets a shell.
    trust(second);
    assert.equal(exec(...SSH, 'echo in').stdout, 'in\n');
  },
);
