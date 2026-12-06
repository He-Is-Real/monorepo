// tools/scripts/worker-card.sh refuses a device it must not erase, writes nothing until the
// device name is typed back, and checks again just before writing. Every test points the script
// at a loop device made here from a small file, never at a real disk; without passwordless sudo
// to make one, those tests are skipped. sudo, podman, dd and zstd are stubs on the script's PATH
// that record each call; the stub sudo runs nothing as root (mkdir and tee land in a fake root
// in the test's temp folder), so the script cannot write, change udev rules or mount anything. Some tests also stub lsblk and findmnt to describe a made-up disk;
// the rest use the real ones and change the loop device while the script waits for its answer.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../worker-card.sh', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'worker-card-test-'));

// Real root commands, only on files and loop devices made here.
const root = (...args) =>
  spawnSync('sudo', ['-n', ...args], { encoding: 'utf8' });
const attached = new Set();
const mounts = new Set();
const attach = (file, loop) => {
  const r = loop
    ? root('losetup', loop, file)
    : root('losetup', '-f', '--show', file);
  if (r.status !== 0) return undefined;
  const dev = loop ?? r.stdout.trim();
  attached.add(dev);
  return dev;
};
const detach = (dev) => {
  root('losetup', '-d', dev);
  attached.delete(dev);
};
// Detach before unmounting: a mounted loop device then goes the moment it is unmounted, before
// a desktop can mount it again by itself.
after(() => {
  for (const dev of attached) root('losetup', '-d', dev);
  for (const dir of mounts) root('umount', dir);
  rmSync(work, { recursive: true, force: true });
});

const file = (name, size = '16M') => {
  const path = join(work, name);
  spawnSync('truncate', ['-s', size, path]);
  return path;
};
const loop = attach(file('card-a.img'));
const skip = loop
  ? false
  : 'cannot make a loop device (needs passwordless sudo)';

const disk = join(work, 'disk.raw');
writeFileSync(disk, 'not a real disk');
const calls = join(work, 'calls');

const bin = (lsblkStub) => {
  const dir = mkdtempSync(join(work, 'bin-'));
  const write = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  // Records every call; the write and the image tools fail, the udev hold steps succeed.
  // mkdir and tee act on a fresh fake root under this bin folder, where /run/udev/rules.d does
  // not exist at first, as on a normal host: tee fails like the real one when the rule's folder
  // is missing. `podman image exists` succeeds, so the Arm way reaches `podman run`.
  const fake = join(dir, 'root');
  write(
    'sudo',
    `echo "sudo $*" >> "${calls}"
case "$1" in
  mkdir) mkdir -p "${fake}\${@: -1}" ;;
  tee) [ -d "$(dirname "${fake}$2")" ] || { echo "tee: $2: No such file or directory" >&2; exit 1; }
       cat > "${fake}$2" ;;
  podman) [ "$2" = image ] || exit 1 ;;
  dd | blockdev) exit 1 ;;
esac`,
  );
  for (const name of ['podman', 'dd', 'zstd'])
    write(name, `echo "${name} $*" >> "${calls}"; exit 1`);
  if (lsblkStub) {
    write('lsblk', lsblkStub);
    write('findmnt', 'echo /dev/made-up-root');
  }
  return dir;
};

// lsblk answers for a made-up disk: `-d ...TYPE,RM,TRAN` gives its kind, `-nrpo
// NAME,MOUNTPOINTS` its mounts, `-nspro` (the system-disk walk) the system disk, `-dbnPo`
// its identity (disk sequence number 9). Asked for the disk sequence number alone, it answers
// 66, as if another disk had taken the name after the identity check.
const madeUp = (over = {}) => {
  const { type, removable, transport, mounted, systemDisk } = {
    type: 'disk',
    removable: '1',
    transport: 'usb',
    mounted: '',
    systemDisk: '/dev/other',
    ...over,
  };
  return bin(`case "$*" in
  *TYPE,RM,TRAN*) echo "${type} ${removable} ${transport}" ;;
  *-nspro*) echo "${systemDisk} disk" ;;
  *"-dno DISK-SEQ"*) echo 66 ;;
  *DISK-SEQ*) echo 'MAJ:MIN="7:0" DISK-SEQ="9" SIZE="16777216" SERIAL="" WWN="" MODEL=""' ;;
  *NAME,MOUNTPOINTS*) echo "\${@: -1}"; ${mounted ? `echo "\${@: -1}1 ${mounted}"` : ':'} ;;
  *) echo "NAME SIZE"; echo "made-up 16G" ;;
esac`);
};

const recorded = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '');
const options = (path) => ({
  encoding: 'utf8',
  env: { PATH: `${path}:/usr/bin:/bin`, TMPDIR: work },
});

const run = (args, path, input = '') => {
  rmSync(calls, { force: true });
  const r = spawnSync('bash', [script, ...args], { ...options(path), input });
  return { ...r, wrote: recorded() };
};

// Starts the script, waits until it has shown what it will erase and is waiting for the typed
// name, runs `meanwhile`, then types `answer`.
const runChanging = (args, path, answer, meanwhile) =>
  new Promise((resolve) => {
    rmSync(calls, { force: true });
    const child = spawn('bash', [script, ...args], options(path));
    let stderr = '';
    let typed = false;
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (!typed && /and writes .* to it\./.test(stderr)) {
        typed = true;
        meanwhile();
        child.stdin.end(`${answer}\n`);
      }
    });
    child.on('close', (status) =>
      resolve({ status, stderr, wrote: recorded() }),
    );
  });

const wroteToDisk = (wrote) => /^sudo (dd|podman run)/m.test(wrote);

test(
  'refuses an internal disk that is neither removable nor on USB',
  { skip },
  () => {
    const r = run(
      ['--yes', '--disk', disk, loop],
      madeUp({ removable: '0', transport: 'sata' }),
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not removable and not on USB/);
    assert.equal(r.wrote, '');
  },
);

test('refuses a partition instead of a whole disk', { skip }, () => {
  const r = run(['--yes', '--disk', disk, loop], madeUp({ type: 'part' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a whole disk/);
  assert.equal(r.wrote, '');
});

test("refuses this machine's own system disk", { skip }, () => {
  const r = run(['--yes', '--disk', disk, loop], madeUp({ systemDisk: loop }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /own system/);
  assert.equal(r.wrote, '');
});

test('refuses a device with a mounted partition', { skip }, () => {
  const r = run(
    ['--yes', '--disk', disk, loop],
    madeUp({ mounted: '/media/card' }),
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /in use, unmount it first/);
  assert.equal(r.wrote, '');
});

test('writes nothing when the typed name does not match', { skip }, () => {
  const r = run(['--disk', disk, loop], madeUp(), 'yes\n');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this erases everything on/);
  assert.match(r.stderr, /not confirmed; nothing was written/);
  assert.equal(r.wrote, '');
});

test(
  'holds the device from automounting, then writes the disk file, once the name is typed back',
  { skip },
  () => {
    const r = run(['--disk', disk, loop], madeUp(), `${loop}\n`);
    // The stub sudo fails dd, so the script stops at the write it tried.
    assert.notEqual(r.status, 0);
    const name = loop.slice('/dev/'.length);
    const lines = r.wrote.trim().split('\n');
    const hold = lines.findIndex((l) => l.startsWith('sudo tee /run/udev/'));
    const write = lines.findIndex((l) => l.startsWith(`sudo dd of=${loop} `));
    assert.ok(write > 0, r.wrote);
    if (existsSync('/run/udev/control')) {
      assert.ok(hold >= 0 && hold < write, r.wrote);
      assert.ok(
        lines.some(
          (l) => l.startsWith(`sudo udevadm trigger`) && l.includes(name),
        ),
        r.wrote,
      );
    }
  },
);

test(
  'on Arm, passes the disk sequence number confirmed by the identity check into the install',
  { skip },
  () => {
    const path = madeUp();
    writeFileSync(
      join(path, 'uname'),
      '#!/usr/bin/env bash\n[ "$1" = -m ] && echo aarch64 || /usr/bin/uname "$@"\n',
    );
    chmodSync(join(path, 'uname'), 0o755);
    const r = run(['--image', 'localhost/worker-os-pi', '--yes', loop], path);
    // The stub sudo fails podman run, so the script stops at the install it tried.
    assert.notEqual(r.status, 0);
    const install = r.wrote
      .split('\n')
      .find((l) => l.startsWith('sudo podman run'));
    assert.ok(install, r.wrote);
    assert.match(install, / -e DISKSEQ=9 /);
  },
);

test(
  'refuses a device that was mounted after the confirmation',
  { skip },
  async () => {
    const fs = file('card-fs.img');
    assert.equal(spawnSync('mkfs.ext4', ['-q', '-F', fs]).status, 0);
    const dev = attach(fs);
    const dir = join(work, 'mnt');
    mkdirSync(dir, { recursive: true });
    const r = await runChanging(['--disk', disk, dev], bin(), dev, () => {
      assert.equal(root('mount', dev, dir).status, 0);
      mounts.add(dir);
    });
    detach(dev);
    root('umount', dir);
    mounts.delete(dir);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /this erases everything on/);
    assert.match(r.stderr, /in use, unmount it first/);
    assert.ok(!wroteToDisk(r.wrote), r.wrote);
  },
);

test(
  'refuses when the device name now belongs to another disk',
  { skip },
  async () => {
    const dev = attach(file('card-b.img'));
    // Same size: only the disk sequence number tells them apart.
    const other = file('other-disk.img');
    const r = await runChanging(['--disk', disk, dev], bin(), dev, () => {
      // The card is pulled out and another disk gets its name.
      detach(dev);
      assert.equal(attach(other, dev), dev);
    });
    detach(dev);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /is not the device it was when this started/);
    assert.ok(!wroteToDisk(r.wrote), r.wrote);
  },
);

test('refuses a name that is not a block device', () => {
  const r = run(['--yes', '--disk', disk, '/dev/null'], madeUp());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a block device/);
  assert.equal(r.wrote, '');
});
