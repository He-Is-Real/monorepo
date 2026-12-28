// The Pi's media worker starts once the machine is enrolled, and nothing but its own unit starts it
// after that (docs/runbooks/worker-os.md, "The media worker"): a crash waits RestartSec, and
// `systemctl stop media-worker` keeps it stopped. A path unit that names the worker's own unit
// breaks this, and on the Pi's systemd (262; not on this machine's Debian one) it also starts a
// worker that failed again at once. A clock that can't be set only delays the first start (CWA-28),
// however fast and however often the check fails: no start or trigger limit of systemd's may leave
// a unit stopped for good. The same goes for the certificate agent (worker-identity.service),
// without which the worker's certificate runs out.
// The image's own units run unchanged under a real systemd on a throwaway machine
// (./worker-machine.mjs). media-worker.service, which Podman makes from media-worker.container on
// a real machine, is a stand-in that notes each start, with that file's own lines about the clock
// and restarts; chrony-wait is one that says at once whether the clock is set, and the agent's program one that notes its start.
// Skipped where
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

/** The lines of the worker's own unit that say when it starts, so the stand-in for it says the same. */
const workerLines = (pattern) =>
  readFileSync(
    inRepo(
      'infra/worker-os/rootfs/usr/share/containers/systemd/media-worker.container',
    ),
    'utf8',
  )
    .split('\n')
    .filter((line) => pattern.test(line))
    .join('\n');

/** More tries than systemd allows a unit by default (5 starts in 10 seconds). */
const TRIES = 20;

test(
  'the media worker starts by itself once the machine is enrolled and its clock is set, however often the clock check fails, waits a minute after a crash, and stays stopped when a person stops it (CWA-28, CWA-44)',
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
    const agentStarted = () =>
      exec('test', '-e', '/var/lib/worker-identity/agent-started').status === 0;
    const is = (unit, property) => sh(`systemctl show -P ${property} ${unit}`);
    await until(
      () => exec('systemctl', 'is-active', 'multi-user.target').status === 0,
      'the start of the machine',
    );
    // The wait between tries is a tenth of a second at first, so that many fit in the test.
    sh(`cat >/etc/systemd/system/chrony-wait.service <<'UNIT'
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/test -e /root/clock-is-set
UNIT
        cat >/etc/systemd/system/media-worker.service <<'UNIT'
[Unit]
${workerLines(/^(Requires|Wants|After|StartLimit\w*)=/)}
[Service]
${workerLines(/^(ExecStartPre=(?!.*media-worker-prepare)|Restart)/)}
ExecStart=/bin/sh -c 'printf x >>/root/starts; exec sleep infinity'
UNIT
        cat >/etc/systemd/system/worker-identity-prepare.service <<'UNIT'
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/true
UNIT
        printf '#!/bin/sh\ntouch /var/lib/worker-identity/agent-started; exec sleep infinity\n' >/usr/bin/node-24
        chmod +x /usr/bin/node-24
        for unit in media-worker worker-identity; do
          install -d /run/systemd/system/$unit.service.d
          printf '[Service]\nRestartSec=100ms\n' >/run/systemd/system/$unit.service.d/fast.conf
        done
        systemctl daemon-reload; touch /root/starts
        systemctl start --no-block worker-identity.service
        systemctl start ${enabled.join(' ')}`);
    assert.equal(starts(), 0, 'started before enrolment');

    // The clock check fails at once, many times over (or until systemd gives up on a unit).
    sh(`install -d /var/lib/worker-identity
        echo dev >/var/lib/worker-identity/environment`);
    await until(
      () =>
        Number(is('media-worker.service', 'NRestarts')) >= TRIES ||
        is('media-worker.path', 'ActiveState') === 'failed',
      `${TRIES} tries with a clock that is not set`,
    );
    assert.equal(starts(), 0, 'started before the clock was set');
    assert.equal(agentStarted(), false, 'the agent before the clock was set');
    sh('touch /root/clock-is-set');
    await until(() => starts() === 1, 'the start of the worker');
    await until(agentStarted, 'the start of the certificate agent');

    // From here on with the unit's own wait: a crash is not followed by a start at once.
    sh(`rm /run/systemd/system/media-worker.service.d/fast.conf
        systemctl daemon-reload
        systemctl kill -s KILL media-worker.service`);
    await until(
      () => is('media-worker.service', 'SubState') === 'auto-restart',
      'the wait after a crash',
    );
    assert.equal(is('media-worker.service', 'RestartUSec'), '1min');
    sh('sleep 2');
    assert.equal(starts(), 1, 'started again at once after a crash');

    // systemd triggers a path unit again the moment the unit it names stops.
    sh('systemctl stop media-worker.service; sleep 2');
    assert.equal(starts(), 1, 'started again after a person stopped it');
    assert.equal(is('media-worker.service', 'ActiveState'), 'inactive');

    // Nor does a clock check that fails bring a stopped worker back.
    sh(`rm /root/clock-is-set; systemctl stop time-sync.target chrony-wait.service
        systemctl start media-worker.service || true
        systemctl stop media-worker.service; touch /root/clock-is-set; sleep 2`);
    assert.equal(starts(), 1, 'started again after a stop with no clock');
    sh('systemctl start media-worker.service');
    await until(() => starts() === 2, 'a start by hand');
  },
);
