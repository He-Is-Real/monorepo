// tools/scripts/worker-disk.sh turns a container image into a disk file and touches nothing
// else: it refuses what it cannot make, installs through a loop device it makes over its own
// new file, points the machine at the target's dev tag whatever image it installed, and leaves
// no loop device or half-made file behind. sudo, uname and xz are stubs on the script's PATH that
// record each call, so nothing runs as root and no image is installed. CI's "Worker OS" workflow
// runs the real script for both targets, which is where a disk file is proved to install.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../worker-disk.sh', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'worker-disk-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const calls = join(work, 'calls');
const bin = mkdtempSync(join(work, 'bin-'));
const write = (name, body) => {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
// `sudo losetup -fP --show <file>` answers a made-up loop device; `sudo podman run` lists the
// image's bound images (BOUND) when run with --entrypoint sh, and is otherwise the install, which
// succeeds unless INSTALL=fail; `sudo podman image exists` fails for MISSING; every other sudo
// call succeeds and does nothing.
write(
  'sudo',
  `echo "sudo $*" >> "${calls}"
case "$1 $2" in
  "losetup -fP") echo /dev/loop-test ;;
  "podman run")
    case " $* " in
      *" --entrypoint sh "*) [ -z "$BOUND" ] || printf '%s\\n' $BOUND ;;
      *) [ "$INSTALL" != fail ] ;;
    esac ;;
  "podman image") [ "\${@: -1}" != "$MISSING" ] ;;
esac`,
);
write('uname', '[ "$1" = -m ] && echo "$MACHINE" || /usr/bin/uname "$@"');
// Like xz: replaces the file with a compressed one beside it.
write('xz', `echo "xz $*" >> "${calls}"; f="\${@: -1}"; mv "$f" "$f.xz"`);

// Lists the loop device's partitions; with MOUNTED=yes its root partition is mounted, as a
// desktop does by itself once the install lets go of it.
write(
  'lsblk',
  `echo /dev/loop-test; [ "$MOUNTED" = yes ] && echo "/dev/loop-testp3 /run/media/someone/root"; true`,
);

const run = (
  args,
  {
    machine = 'x86_64',
    install = 'ok',
    mounted = 'no',
    bound = '',
    missing = '',
  } = {},
) => {
  rmSync(calls, { force: true });
  const r = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    cwd: work,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      MACHINE: machine,
      INSTALL: install,
      MOUNTED: mounted,
      BOUND: bound,
      MISSING: missing,
    },
  });
  const recorded = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  return { ...r, lines: recorded.trim().split('\n').filter(Boolean) };
};

test('refuses without a target, or with one it does not know', () => {
  for (const args of [[], ['--target', 'mac']]) {
    const r = run(args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /give --target pi or --target pc/);
    assert.deepEqual(r.lines, []);
  }
});

test("refuses a target whose processor is not this machine's", () => {
  const pi = run(['--target', 'pi'], { machine: 'x86_64' });
  assert.equal(pi.status, 1);
  assert.match(pi.stderr, /needs a aarch64 machine; this is x86_64/);
  const pc = run(['--target', 'pc'], { machine: 'aarch64' });
  assert.equal(pc.status, 1);
  assert.match(pc.stderr, /needs a x86_64 machine; this is aarch64/);
  assert.deepEqual([...pi.lines, ...pc.lines], []);
});

test('refuses an output that is not an .img.xz or .img file', () => {
  const r = run(['--target', 'pc', '--output', join(work, 'pc.raw')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /must end in \.img\.xz/);
});

test('refuses to replace a file that already exists', () => {
  const output = join(work, 'existing.img.xz');
  writeFileSync(output, 'kept');
  const r = run(['--target', 'pc', '--output', output]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already exists/);
  assert.equal(readFileSync(output, 'utf8'), 'kept');
  assert.deepEqual(r.lines, []);
});

test('installs a local image through its own loop device, pointed at the dev tag, then compresses', () => {
  const output = join(work, 'pi.img.xz');
  const r = run(
    [
      '--target',
      'pi',
      '--source',
      'localhost/worker-os-pi:build',
      '--output',
      output,
    ],
    { machine: 'aarch64' },
  );
  assert.equal(r.status, 0, r.stderr);
  const at = (prefix) => r.lines.findIndex((l) => l.startsWith(prefix));
  const attach = at(`sudo losetup -fP --show ${join(work, 'pi.img')}`);
  const install = at('sudo podman run --rm --privileged');
  const detach = at('sudo losetup -d /dev/loop-test');
  const compress = at(`xz -T0 ${join(work, 'pi.img')}`);
  assert.ok(
    attach >= 0 && attach < install && install < detach && detach < compress,
    r.lines.join('\n'),
  );
  const line = r.lines[install];
  assert.match(line, / -e DEVICE=\/dev\/loop-test /);
  assert.match(line, / -e TARGET=pi /);
  assert.match(line, / -e TARGET_REF=ghcr\.io\/he-is-real\/worker-os-pi:dev /);
  assert.match(line, / --platform linux\/arm64 /);
  assert.match(line, / localhost\/worker-os-pi:build bash /);
  // A local image is used as it is, never pulled.
  assert.equal(at('sudo podman pull'), -1);
  assert.ok(existsSync(output));
  assert.ok(!existsSync(join(work, 'pi.img')));
});

test('pulls the PC dev tag by default', () => {
  const output = join(work, 'pc.img');
  const r = run(['--target', 'pc', '--output', output]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(
    r.lines.includes(
      'sudo podman pull --platform linux/amd64 ghcr.io/he-is-real/worker-os-pc:dev',
    ),
    r.lines.join('\n'),
  );
  // An .img output is left uncompressed.
  assert.ok(!r.lines.some((l) => l.startsWith('xz')));
  assert.ok(existsSync(output));
});

test('a worker on a registry, by digest, goes into the disk file the way an update brings it: bootc pulls it (CWA-13)', () => {
  // bootc cannot copy an image named by digest out of root's store (--bound-images stored):
  // "Digest of source image's manifest would not match destination reference". So bootc
  // pulls it straight into the disk file's own store, and this script does not pull it first.
  const worker = 'ghcr.io/he-is-real/media-worker@sha256:' + 'a'.repeat(64);
  const r = run(['--target', 'pc', '--output', join(work, 'bound.img')], {
    bound: worker,
  });
  assert.equal(r.status, 0, r.stderr);
  const install = r.lines.find((l) =>
    l.startsWith('sudo podman run --rm --privileged'),
  );
  assert.match(install, / -e BOUND_IMAGES=pull /);
  // ... which the install inside the container hands to bootc.
  assert.match(
    readFileSync(script, 'utf8'),
    /bootc install to-disk [^\n]*\\\n\s+--bound-images "\$BOUND_IMAGES" "\$DEVICE"/,
  );
  assert.ok(
    !r.lines.some((l) => l.includes(`pull --platform linux/amd64 ${worker}`)),
    r.lines.join('\n'),
  );
});

test("a worker built on this machine is copied from root's Podman store, and refused when it is not there", () => {
  const local = 'localhost/media-worker:build';
  const stored = run(['--target', 'pc', '--output', join(work, 'local.img')], {
    bound: local,
  });
  assert.equal(stored.status, 0, stored.stderr);
  const install = stored.lines.find((l) =>
    l.startsWith('sudo podman run --rm --privileged'),
  );
  assert.match(install, / -e BOUND_IMAGES=stored /);

  const missing = run(
    ['--target', 'pc', '--output', join(work, 'missing.img')],
    { bound: local, missing: local },
  );
  assert.equal(missing.status, 1);
  assert.match(
    missing.stderr,
    /names localhost\/media-worker:build, which is not in root's Podman store/,
  );
  assert.ok(!missing.lines.some((l) => l.startsWith('sudo losetup')));
});

test('refuses a system that names both a local image and one on a registry: bootc fetches them all one way', () => {
  const r = run(['--target', 'pc', '--output', join(work, 'mixed.img')], {
    bound: `localhost/media-worker:build ghcr.io/he-is-real/other@sha256:${'b'.repeat(64)}`,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /both local images and images on a registry/);
  assert.ok(!r.lines.some((l) => l.startsWith('sudo losetup')));
});

test('a failed install leaves no loop device and no half-made file', () => {
  const output = join(work, 'failed.img.xz');
  const r = run(['--target', 'pc', '--output', output], { install: 'fail' });
  assert.notEqual(r.status, 0);
  assert.ok(
    r.lines.includes('sudo losetup -d /dev/loop-test'),
    r.lines.join('\n'),
  );
  assert.ok(!existsSync(join(work, 'failed.img')));
  assert.ok(!existsSync(output));
});

test('unmounts what a desktop mounted from the new file before removing the loop device', () => {
  const output = join(work, 'mounted.img');
  const r = run(['--target', 'pc', '--output', output], { mounted: 'yes' });
  assert.equal(r.status, 0, r.stderr);
  const umount = r.lines.indexOf('sudo umount /dev/loop-testp3');
  const detach = r.lines.indexOf('sudo losetup -d /dev/loop-test');
  assert.ok(umount >= 0 && umount < detach, r.lines.join('\n'));
});

test('git ignores the disk files it makes in a checkout, compressed or not', () => {
  const repo = fileURLToPath(new URL('../../..', import.meta.url));
  for (const target of ['pc', 'pi']) {
    for (const name of [
      `worker-os-${target}.img.xz`,
      `worker-os-${target}.img`,
    ]) {
      const r = spawnSync('git', ['check-ignore', '-q', name], { cwd: repo });
      assert.equal(r.status, 0, `${name} is not ignored`);
    }
  }
});
