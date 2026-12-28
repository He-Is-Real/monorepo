// The Pi's media worker starts once the machine is enrolled, and nothing but its own unit starts it
// after that (docs/runbooks/worker-os.md, "The media worker"): `systemctl stop media-worker` keeps
// it stopped. A path unit that names the worker's own unit breaks this, and on the Pi's systemd
// (262; not on this machine's Debian one) it also starts a worker that failed again at once,
// without the unit's RestartSec. The image's own units run unchanged under a real systemd on a
// throwaway machine (./worker-machine.mjs); only media-worker.service, which Podman makes from
// media-worker.container on a real machine, is a stand-in that notes each start. Skipped where
// Podman is not installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bootMachine, inRepo, skip, until } from './worker-machine.mjs';

/** The units the Pi's image enables for the media worker (its Containerfile's arm64 branch). */
const enabled = /arm64\)[^;]*;[\s\\]*systemctl enable ([^;]*?) *;;/
  .exec(readFileSync(inRepo('infra/worker-os/Containerfile'), 'utf8'))[1]
  .split(/\s+/);

test(
  'the media worker starts when the machine is enrolled, and stays stopped when a person stops it (CWA-44)',
  { skip, timeout: 120_000 },
  async () => {
    const { exec } = await bootMachine({
      mounts: {
        '/usr/local/lib/systemd/system':
          'infra/worker-os/rootfs/usr/lib/systemd/system',
      },
    });
    const sh = (script) => {
      const r = exec('bash', '-euc', script);
      assert.equal(r.status, 0, `${script}\n${r.stdout}${r.stderr}`);
      return r.stdout.trim();
    };
    const starts = () => sh('cat /root/starts').length;
    await until(
      () => exec('systemctl', 'is-active', 'multi-user.target').status === 0,
      'the start of the machine',
    );
    sh(`cat >/etc/systemd/system/media-worker.service <<'UNIT'
[Service]
ExecStart=/bin/sh -c 'printf x >>/root/starts; exec sleep infinity'
Restart=always
RestartSec=60
UNIT
        systemctl daemon-reload; touch /root/starts
        systemctl start ${enabled.join(' ')}`);
    assert.equal(starts(), 0, 'started before enrolment');

    sh(`install -d /var/lib/worker-identity
        echo dev >/var/lib/worker-identity/environment`);
    await until(() => starts() === 1, 'the start of the worker');

    // systemd triggers a path unit again the moment the unit it names stops.
    sh('systemctl stop media-worker.service; sleep 2');
    assert.equal(starts(), 1, 'started again after a person stopped it');
  },
);
