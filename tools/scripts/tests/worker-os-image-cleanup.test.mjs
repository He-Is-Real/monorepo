// infra/worker-os/rootfs/usr/libexec/worker-os/image-cleanup keeps only the program images the
// running system names (REQ-DIR-037): it removes every other image in the store, named or not,
// keeps the named ones whether or not their unit runs, and keeps an image a container still uses.
// It runs the real script against real Podman, in a throwaway store of its own with images made
// offline (`podman import` of an empty file system), so nothing is downloaded and no other store
// is touched. Skipped where Podman is not installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL(
    '../../../infra/worker-os/rootfs/usr/libexec/worker-os/image-cleanup',
    import.meta.url,
  ),
);
const hasPodman = spawnSync('podman', ['--version']).status === 0;
const work = mkdtempSync(join(tmpdir(), 'image-cleanup-test-'));
const env = {
  ...process.env,
  CONTAINERS_STORAGE_CONF: join(work, 'storage.conf'),
  WORKER_OS_BOUND_IMAGES: join(work, 'bound-images.d'),
};
writeFileSync(
  env.CONTAINERS_STORAGE_CONF,
  `[storage]\ndriver = "vfs"\ngraphroot = "${work}/root"\nrunroot = "${work}/run"\n`,
);
mkdirSync(env.WORKER_OS_BOUND_IMAGES);

const podman = (...args) => {
  const r = spawnSync('podman', args, { env, encoding: 'utf8' });
  assert.equal(r.status, 0, `podman ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
after(() => {
  if (hasPodman) spawnSync('podman', ['unshare', 'rm', '-rf', work], { env });
  rmSync(work, { recursive: true, force: true });
});

/** An image of one small file, made offline; returns its id. */
const image = (name, content) => {
  const dir = mkdtempSync(join(work, 'fs-'));
  writeFileSync(join(dir, 'file'), content);
  const tar = join(work, `${content}.tar`);
  assert.equal(spawnSync('tar', ['-C', dir, '-cf', tar, 'file']).status, 0);
  return podman('import', '-q', tar, ...(name ? [name] : [])).replace(
    /^sha256:/,
    '',
  );
};
const ids = () =>
  new Set(JSON.parse(podman('images', '--format', 'json')).map((i) => i.Id));

test(
  'removes the images the system does not name and keeps the ones it names, or a container uses (REQ-DIR-037)',
  { skip: !hasPodman && 'Podman is not installed' },
  () => {
    const worker = image('ghcr.io/he-is-real/media-worker:named', 'worker');
    const test1 = image('localhost/tmt:parakeet', 'tmt');
    const test2 = image('docker.io/library/python:3.12-slim', 'python');
    const untagged = image(null, 'untagged');
    const inUse = image('localhost/in-use:1', 'in-use');
    podman('create', '--name', 'holder', 'localhost/in-use:1', '/file');
    // As the operating system's image names its worker: a Quadlet file in bound-images.d.
    writeFileSync(
      join(env.WORKER_OS_BOUND_IMAGES, 'media-worker.container'),
      '[Container]\nImage=ghcr.io/he-is-real/media-worker:named\nPull=never\n',
    );

    const r = spawnSync('bash', [script], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);

    const left = ids();
    assert.ok(left.has(worker), 'the named worker image stays');
    assert.ok(left.has(inUse), 'an image a container uses stays');
    for (const gone of [test1, test2, untagged]) assert.ok(!left.has(gone));
    // Names and sizes only, one line per image, and a count.
    assert.match(r.stdout, /removed image localhost\/tmt:parakeet \(\d+ MB\)/);
    assert.match(
      r.stdout,
      /removed image docker\.io\/library\/python:3\.12-slim/,
    );
    assert.match(r.stdout, /removed image <untagged> [0-9a-f]{12}/);
    assert.match(
      r.stdout,
      /kept image localhost\/in-use:1 .*a container still uses it/,
    );
    assert.doesNotMatch(r.stdout, /media-worker/);
    assert.match(r.stdout, /image cleanup done, 3 removed\n$/);

    // Run again: nothing more to remove.
    const again = spawnSync('bash', [script], { env, encoding: 'utf8' });
    assert.match(again.stdout, /image cleanup done, 0 removed\n$/);
  },
);

test(
  'keeps nothing when the system names no image, and stops with an error when Podman cannot list its store',
  { skip: !hasPodman && 'Podman is not installed' },
  () => {
    rmSync(join(env.WORKER_OS_BOUND_IMAGES, 'media-worker.container'), {
      force: true,
    });
    spawnSync('podman', ['rm', '-f', 'holder'], { env });
    image('localhost/left:1', 'left');
    const r = spawnSync('bash', [script], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(ids().size, 0);

    // A Podman that fails, first on PATH (never the real one with another store).
    const bin = join(work, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'podman'), '#!/bin/sh\nexit 125\n', {
      mode: 0o755,
    });
    const broken = spawnSync('bash', [script], {
      env: { ...env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.notEqual(broken.status, 0);
    assert.doesNotMatch(broken.stdout, /cleanup done/);
  },
);
