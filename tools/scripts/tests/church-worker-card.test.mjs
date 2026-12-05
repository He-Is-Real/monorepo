// tools/scripts/church-worker-card.sh refuses a device it must not erase, and writes nothing
// until the device name is typed back. lsblk and findmnt are stubs that describe a made-up
// device; docker, sudo, dd and zstd are stubs that record any call and fail, so no test can
// write to a disk. The script's own `[ -b ]` check needs a real block device path, which is
// only looked at, never opened.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../church-worker-card.sh', import.meta.url),
);
const work = mkdtempSync(join(tmpdir(), 'church-worker-card-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

// Resolved, as the script resolves it (/dev/cdrom is a link to /dev/sr0).
const found = readdirSync('/dev')
  .map((name) => `/dev/${name}`)
  .find((path) => {
    try {
      return statSync(path).isBlockDevice();
    } catch {
      return false;
    }
  });
const blockDevice = found && realpathSync(found);
const skip = blockDevice ? false : 'no block device on this machine';

const disk = join(work, 'disk.raw');
writeFileSync(disk, 'not a real disk');
const calls = join(work, 'calls');

// lsblk answers for the made-up device: `-d ...TYPE,RM,TRAN` gives its kind, `-nrpo
// NAME,MOUNTPOINTS` its mounts, `-nspro` (the system-disk walk) the system disk.
const stubs = ({ type, removable, transport, mounts = '', systemDisk }) => {
  const dir = mkdtempSync(join(work, 'bin-'));
  const write = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  write(
    'lsblk',
    `case "$*" in
  *TYPE,RM,TRAN*) echo "${type} ${removable} ${transport}" ;;
  *-nspro*) echo "${systemDisk} disk" ;;
  *NAME,MOUNTPOINTS*) echo "$(readlink -f "\${@: -1}")"; ${mounts ? `echo "$(readlink -f "\${@: -1}")1 ${mounts}"` : ':'} ;;
  *) echo "NAME SIZE"; echo "made-up 16G" ;;
esac`,
  );
  write('findmnt', 'echo /dev/made-up-root');
  for (const name of ['docker', 'sudo', 'dd', 'zstd'])
    write(name, `echo "${name} $*" >> "${calls}"; exit 1`);
  return dir;
};

const run = (args, device, input = '') => {
  rmSync(calls, { force: true });
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    input,
    env: { PATH: `${device.bin}:/usr/bin:/bin`, TMPDIR: work },
  });
  const wrote = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  return { ...result, wrote };
};

const usbCard = (over = {}) => ({
  bin: stubs({
    type: 'disk',
    removable: '1',
    transport: 'usb',
    systemDisk: '/dev/other',
    ...over,
  }),
});

test(
  'refuses an internal disk that is neither removable nor on USB',
  { skip },
  () => {
    const r = run(
      ['--yes', '--disk', disk, blockDevice],
      usbCard({ removable: '0', transport: 'sata' }),
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not removable and not on USB/);
    assert.equal(r.wrote, '');
  },
);

test('refuses a partition instead of a whole disk', { skip }, () => {
  const r = run(
    ['--yes', '--disk', disk, blockDevice],
    usbCard({ type: 'part' }),
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a whole disk/);
  assert.equal(r.wrote, '');
});

test("refuses this machine's own system disk", { skip }, () => {
  const r = run(
    ['--yes', '--disk', disk, blockDevice],
    usbCard({ systemDisk: blockDevice }),
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /own system/);
  assert.equal(r.wrote, '');
});

test('refuses a device with a mounted partition', { skip }, () => {
  const r = run(
    ['--yes', '--disk', disk, blockDevice],
    usbCard({ mounts: '/media/card' }),
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /in use, unmount it first/);
  assert.equal(r.wrote, '');
});

test('writes nothing when the typed name does not match', { skip }, () => {
  const r = run(['--disk', disk, blockDevice], usbCard(), 'yes\n');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this erases everything on/);
  assert.match(r.stderr, /not confirmed; nothing was written/);
  assert.equal(r.wrote, '');
});

test(
  'writes the disk file once the device name is typed back',
  { skip },
  () => {
    const r = run(['--disk', disk, blockDevice], usbCard(), `${blockDevice}\n`);
    // The sudo stub fails, so the script stops at the write it tried.
    assert.notEqual(r.status, 0);
    assert.match(r.wrote, new RegExp(`^sudo dd of=${blockDevice} `, 'm'));
  },
);

test('refuses a name that is not a block device', () => {
  const r = run(['--yes', '--disk', disk, '/dev/null'], usbCard());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a block device/);
  assert.equal(r.wrote, '');
});
