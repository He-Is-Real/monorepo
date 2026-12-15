// ../crap-report/worker-machine-image.mjs's build lock: test files that start together build the
// worker machine's image once; the first to take the lock builds while the others wait. The lock
// is the kernel's (flock), held by the build's own processes, so it is free the moment the build
// ends however it ends, and it is held for as long as the build runs, even when the Node process
// that started it was killed. A stand-in build (fixtures/worker-machine-image/fake-build.mjs)
// takes podman's place; each test has a lock file of its own.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  BUILD_COMMAND,
  buildHoldingLock,
  HELD,
  IMAGE,
} from '../crap-report/worker-machine-image.mjs';
import { tempFolder } from './temp-folder.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const FAKE = join(here, 'fixtures/worker-machine-image/fake-build.mjs');
const MODULE = join(here, '../crap-report/worker-machine-image.mjs');
const work = tempFolder('worker-machine-image-test-');

let n = 0;
/**
 * A lock file and a folder for the stand-in builds' records, new for each test. However test t
 * ends, its stand-in builds are told to finish and the lock is waited for, so a failed assertion
 * leaves no build running. stop: async () => …, run first, for a build that does not watch for that.
 */
function setup(t, stop) {
  n += 1;
  const folder = join(work, `case-${n}`);
  mkdirSync(folder);
  const lock = join(work, `lock-${n}`);
  t.after(async () => {
    await stop?.();
    writeFileSync(join(folder, 'finish'), '');
    const left = [...records(folder, 'holding'), ...records(folder, 'step')];
    await stoppedAndFree(left, lock);
  });
  return { lock, folder };
}
const fake = (folder, mode) => [process.execPath, FAKE, folder, mode];
/** Process ids from the stand-in builds' records named <kind>-<pid> (started, step). */
const records = (folder, kind) =>
  readdirSync(folder)
    .filter((f) => f.startsWith(`${kind}-`))
    .map((f) => Number(f.slice(kind.length + 1)));
const started = (folder) => records(folder, 'started');
/** Whether another process could take the lock now. */
const lockFree = (lock) =>
  spawnSync('flock', ['-n', lock, 'true']).status === 0;
/** Waits until the hold build and its step have both started → their process ids. */
async function holding(folder) {
  await until(
    () =>
      records(folder, 'holding').length === 1 &&
      records(folder, 'step').length === 1,
    'the build and its step had not started',
  );
  return [...records(folder, 'holding'), ...records(folder, 'step')];
}
/** Waits until none of pids runs and the lock is free (the kernel frees it as the last holder ends). */
async function stoppedAndFree(pids, lock) {
  await until(() => !pids.some(running), `${pids} still running`);
  await until(() => lockFree(lock), 'the lock was still held');
}
/** Whether the process lives: in /proc and not a zombie (one that ended but is not reaped yet). */
const running = (pid) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    return state !== 'Z' && state !== 'X';
  } catch {
    return false;
  }
};
/** The supervisor of this test's build: the Node process running build-supervisor.mjs whose command line names the test's folder. */
const supervisors = (folder) =>
  processes(
    (c) =>
      c.split(' ')[1]?.endsWith('/build-supervisor.mjs') && c.includes(folder),
  );

/** The limit these tests pass, far longer than any of them runs: reachLimit makes it pass. */
const LIMIT = { limitMs: 300_000 };
/**
 * Makes the limit of this test's running build pass now. timeout's own timer sends it SIGALRM when
 * the limit is up; sending that signal here has the same effect, so no test races a clock.
 */
function reachLimit(folder) {
  const found = processes(
    (c) => c.startsWith('timeout -k 5 300 ') && c.includes(folder),
  );
  assert.equal(found.length, 1, 'no timeout with the limit runs the build');
  process.kill(found[0], 'SIGALRM');
}

/** The run's result, or a failure if it has not settled within 20 s. */
async function settled(run) {
  let bound;
  const late = new Promise((_, fail) => {
    bound = setTimeout(
      () => fail(new Error('the run did not settle within 20 s')),
      20_000,
    );
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(bound);
  }
}

/** Polls until check() is true; fails after limitMs (20 s). */
async function until(check, what, limitMs = 20_000) {
  const end = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() > end) assert.fail(`${what} within ${limitMs / 1000} s`);
    await wait(20);
  }
}

test('with no other build, the build runs and its success is returned', async (t) => {
  const { lock, folder } = setup(t);
  assert.equal(
    await buildHoldingLock({ lock, command: fake(folder, 'ok') }),
    '',
  );
  assert.equal(started(folder).length, 1);
});

test("a failed build returns the build's last error line", async (t) => {
  const { lock, folder } = setup(t);
  assert.equal(
    await buildHoldingLock({ lock, command: fake(folder, 'fail') }),
    'Error: no such base image',
  );
});

test('of two runs started together, exactly one builds; the other is told the lock is held and runs nothing', async (t) => {
  const { lock, folder } = setup(t);
  const runs = [1, 2].map(() =>
    buildHoldingLock({ lock, command: fake(folder, 'hold') }),
  );
  const first = await Promise.race(runs);
  assert.equal(first, HELD);
  await until(() => started(folder).length === 1, 'the build had not started');
  writeFileSync(join(folder, 'finish'), '');
  assert.deepEqual((await Promise.all(runs)).sort(), ['', HELD].sort());
  assert.equal(started(folder).length, 1);
});

test('a build whose Node process was killed (SIGKILL) keeps the lock until it ends: no second build starts beside it; then the next run builds at once', async (t) => {
  const { lock, folder } = setup(t);
  // A test run that starts the build, then is killed.
  const script = `import(${JSON.stringify(MODULE)}).then((m) => m.buildHoldingLock(${JSON.stringify(
    { lock, command: fake(folder, 'hold') },
  )}));`;
  const run = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: 'ignore',
  });
  const ended = new Promise((done) => run.on('close', done));
  await until(() => started(folder).length === 1, 'the build had not started');
  const [build] = started(folder);
  run.kill('SIGKILL');
  await ended;
  assert.ok(running(build), 'the build stopped with its Node process');

  const other = setup(t).folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    HELD,
  );
  assert.deepEqual(started(other), []);

  writeFileSync(join(folder, 'finish'), '');
  await stoppedAndFree([build], lock);
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    '',
  );
  assert.equal(started(other).length, 1);
});

test('when the build itself is killed (SIGKILL), the step it started is stopped before the run settles and the lock is free; the next run builds at once', async (t) => {
  const { lock, folder } = setup(t);
  const first = buildHoldingLock({ lock, command: fake(folder, 'hold') });
  const [build, step] = await holding(folder);
  process.kill(build, 'SIGKILL');
  assert.equal(await first, 'the build was killed (SIGKILL)');
  // Nothing of the build may outlive the run: the lock would be free while its step still ran.
  assert.equal(running(step), false, 'the step still runs');
  assert.equal(lockFree(lock), true);
  const other = setup(t).folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    '',
  );
});

test('a build past the limit is stopped with its whole process group, and the lock is free again', async (t) => {
  const { lock, folder } = setup(t);
  const run = buildHoldingLock({
    lock,
    command: fake(folder, 'hold'),
    ...LIMIT,
  });
  const pids = await holding(folder);
  reachLimit(folder);
  assert.match(await settled(run), /^no image after/);
  await stoppedAndFree(pids, lock);
  assert.equal(existsSync(join(folder, 'finish')), false);
  const other = setup(t).folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    '',
  );
});

test('when only the supervisor is killed (SIGKILL), the build and its step keep the lock until they end', async (t) => {
  const { lock, folder } = setup(t);
  const run = buildHoldingLock({ lock, command: fake(folder, 'hold') });
  const pids = await holding(folder);
  const [supervisor] = supervisors(folder);
  process.kill(supervisor, 'SIGKILL');
  const result = await settled(run);
  assert.ok(pids.every(running), 'the build stopped with its supervisor');
  assert.equal(lockFree(lock), false, 'the lock is free while the build runs');
  assert.equal(result, "the build's supervisor was killed (SIGKILL)");
  const other = setup(t).folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    HELD,
  );
  writeFileSync(join(folder, 'finish'), '');
  await stoppedAndFree(pids, lock);
});

test('when the Node process and then the supervisor are killed (SIGKILL), timeout alone still stops the build and its step at the limit, and only then is the lock free', async (t) => {
  const { lock, folder } = setup(t);
  // A test run that starts the build and is killed, so nothing of Node's can stop the build.
  const script = `import(${JSON.stringify(MODULE)}).then((m) => m.buildHoldingLock(${JSON.stringify(
    { lock, command: fake(folder, 'hold'), ...LIMIT },
  )}));`;
  const run = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: 'ignore',
  });
  const ended = new Promise((done) => run.on('close', done));
  const pids = await holding(folder);
  run.kill('SIGKILL');
  await ended;
  process.kill(supervisors(folder)[0], 'SIGKILL');
  reachLimit(folder);
  await until(() => !pids.some(running), `${pids} still running`);
  assert.equal(existsSync(join(folder, 'finish')), false);
  await until(() => lockFree(lock), 'the lock was still held');
});

test('when the Node process that started a build exits, the build and the step it started stop and the lock is free', async (t) => {
  const { lock, folder } = setup(t);
  const script = `
    const m = await import(${JSON.stringify(MODULE)});
    const { existsSync, readdirSync } = await import('node:fs');
    m.buildHoldingLock(${JSON.stringify({ lock, command: fake(folder, 'hold') })});
    setInterval(() => {
      if (readdirSync(${JSON.stringify(folder)}).some((f) => f.startsWith('step-'))) process.exit(0);
    }, 20);`;
  const run = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: 'ignore',
  });
  assert.equal(await new Promise((done) => run.on('close', done)), 0);
  await stoppedAndFree(await holding(folder), lock);
});

test('Ctrl-C on a test run that is building (SIGINT to the run) stops the build and the step it started, and frees the lock', async (t) => {
  const { lock, folder } = setup(t);
  const env = {
    ...process.env,
    WORKER_IMAGE_TEST: JSON.stringify({ lock, command: fake(folder, 'hold') }),
  };
  delete env.NODE_TEST_CONTEXT;
  const run = spawn(
    process.execPath,
    [
      '--test',
      join(here, 'fixtures/worker-machine-image/interrupted.test.mjs'),
    ],
    { detached: true, stdio: 'ignore', env },
  );
  const ended = new Promise((done) => run.on('close', done));
  try {
    const pids = await holding(folder);
    process.kill(-run.pid, 'SIGINT');
    await ended;
    await stoppedAndFree(pids, lock);
  } finally {
    try {
      process.kill(-run.pid, 'SIGKILL');
    } catch {
      // ended
    }
  }
});

/** The base image the worker machine's Containerfile names. */
const BASE = readFileSync(
  join(here, '../crap-report/worker-machine.Containerfile'),
  'utf8',
).match(/^FROM (\S+)/m)[1];

/** A stand-in podman for BUILD_COMMAND: records its calls; `image exists` answers per $HAS_IMAGE. */
function stubPodman() {
  const bin = join(work, `bin-${(n += 1)}`);
  mkdirSync(bin);
  const calls = join(bin, 'calls');
  writeFileSync(
    join(bin, 'podman'),
    `#!/bin/sh\necho "$*" >> "${calls}"\n[ "$1 $2" != "image exists" ] || [ "$HAS_IMAGE" = yes ]\n`,
    { mode: 0o755 },
  );
  return { bin, calls };
}

for (const [what, has, expected] of [
  [
    'another run built the image while this one waited for the lock: no second build',
    'yes',
    [`image exists ${IMAGE}`],
  ],
  [
    "the image is still missing once the lock is taken: it is built, each RUN step in podman's process group (chroot isolation)",
    'no',
    [
      `image exists ${IMAGE}`,
      `image exists ${BASE}`,
      `pull -q ${BASE}`,
      `tag ${BASE} localhost/BUILD:base`,
      `build --isolation=chroot --layers=false -q --from localhost/BUILD:base -t ${IMAGE} -f ${BUILD_COMMAND[5]} ${BUILD_COMMAND[6]}`,
    ],
  ],
]) {
  test(`under the lock the image is checked again: ${what}`, async (t) => {
    const { lock } = setup(t);
    const { bin, calls } = stubPodman();
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      HAS_IMAGE: has,
    };
    assert.equal(await buildHoldingLock({ lock, env }), '');
    // Every call names the same build; BUILD stands for its name.
    const made = readFileSync(calls, 'utf8');
    const names = new Set(made.match(/worker-image-build-[0-9a-f]{16}/g));
    assert.equal(names.size, 1, made);
    assert.deepEqual(
      made
        .replaceAll([...names][0], 'BUILD')
        .trim()
        .split('\n'),
      [
        ...expected,
        'untag localhost/BUILD:base localhost/BUILD:base',
        'rm -f -i BUILD-working-container',
      ],
    );
    assert.equal(readFileSync(lock, 'utf8'), '');
  });
}

// Real Podman: a RUN step of a chroot build is a process of the build's group, not a child that
// ends with podman. Skipped where Podman is not installed.
const podman =
  spawnSync('podman', ['--version'], { timeout: 20_000 }).status === 0
    ? false
    : 'Podman is not installed';

/** Process ids whose command line (arguments joined by spaces) matches. */
function processes(matches) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return matches(
          readFileSync(`/proc/${pid}/cmdline`, 'utf8')
            .split('\0')
            .join(' ')
            .trim(),
        );
      } catch {
        return false;
      }
    })
    .map(Number);
}

test(
  'when podman alone is killed (SIGKILL) during a real build, the RUN step it started is stopped before the run settles and the lock is free',
  { skip: podman, timeout: 240_000 },
  async (t) => {
    const { lock, folder } = setup(t);
    const seconds = 600 + Math.floor(Math.random() * 1_000_000);
    const tag = `localhost/worker-machine-image-test:${seconds}`;
    // Buildah names a build's working container after its base image, and a build killed this way
    // leaves it behind. A base tag of this test's own gives it a name only this test uses, so the
    // test removes exactly that container afterwards.
    const name = `worker-machine-image-test-${seconds}`;
    const base = `localhost/${name}:base`;
    const podmanSync = (...args) =>
      spawnSync('podman', args, { stdio: 'ignore', timeout: 180_000 }).status;
    if (podmanSync('image', 'exists', BASE) !== 0)
      assert.equal(podmanSync('pull', '-q', BASE), 0, `could not pull ${BASE}`);
    assert.equal(podmanSync('tag', BASE, base), 0);
    writeFileSync(
      join(folder, 'Containerfile'),
      `FROM ${base}\nRUN sleep ${seconds}\n`,
    );
    const run = buildHoldingLock({
      lock,
      command: [
        'podman',
        'build',
        '--isolation=chroot',
        '--no-cache',
        '-q',
        '-t',
        tag,
        '-f',
        join(folder, 'Containerfile'),
        folder,
      ],
    });
    const isStep = (c) => c === `sleep ${seconds}`;
    try {
      await until(
        () => processes(isStep).length === 1,
        'the RUN step had not started',
        180_000,
      );
      const step = processes(isStep)[0];
      const builds = processes(
        (c) => c.startsWith('podman build') && c.includes(tag),
      );
      assert.ok(builds.length > 0);
      for (const pid of builds) process.kill(pid, 'SIGKILL');
      assert.notEqual(await run, '');
      assert.equal(running(step), false, 'the RUN step still runs');
      assert.equal(lockFree(lock), true);
    } finally {
      // If the test failed early the build may still run: stop it and wait for the lock first.
      for (const pid of supervisors(folder)) process.kill(pid, 'SIGTERM');
      await run;
      await until(() => lockFree(lock), 'the build had not stopped');
      podmanSync('rm', '-f', `${name}-working-container`);
      podmanSync('rmi', '-f', tag);
      // Only this test's own name: `podman untag <image>` alone removes every name the image has.
      podmanSync('untag', base, base);
    }
  },
);

/**
 * A real build through BUILD_COMMAND's own script, of an image and Containerfile of
 * this test's own. Its second RUN step leaves a marker file in the build's container, then sleeps,
 * so the test can find that container's files in Podman's store whatever the container is called.
 */
function realBuild(t) {
  const { lock, folder } = setup(t, () => stop());
  const id = randomBytes(6).toString('hex');
  const seconds = 600 + (parseInt(id, 16) % 1_000_000_000);
  const tag = `localhost/worker-machine-image-test:${id}`;
  const file = join(folder, 'Containerfile');
  writeFileSync(
    file,
    `FROM ${BASE}\nRUN true\nRUN touch /marker-${id} && sleep ${seconds}\n`,
  );
  const run = buildHoldingLock({
    lock,
    command: [...BUILD_COMMAND.slice(0, 4), tag, file, folder, BASE],
    ...LIMIT,
  });
  const step = () => processes((c) => c === `sleep ${seconds}`);
  const build = {
    lock,
    folder,
    run,
    step,
    podman: () =>
      processes((c) => c.startsWith('podman build') && c.includes(tag)),
    started: () =>
      until(() => step().length === 1, 'the RUN step had not started', 180_000),
    /** The marker's paths in Podman's store: none once the build's container is gone. */
    left: () => filesInStore(`marker-${id}`),
  };
  const stop = async () => {
    for (const pid of supervisors(folder)) process.kill(pid, 'SIGTERM');
    await run;
    for (const pid of build.podman()) process.kill(pid, 'SIGKILL');
    for (const pid of step()) process.kill(pid, 'SIGKILL');
    await until(() => lockFree(lock), 'the build had not stopped');
    // Removes what the build left if its own supervisor could not.
    await buildHoldingLock({ lock, command: ['true'] });
  };
  return build;
}
const unshared = (...args) =>
  spawnSync('podman', ['unshare', ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  }).stdout.trim();
let store;
function filesInStore(name) {
  store ??= spawnSync('podman', ['info', '--format', '{{.Store.GraphRoot}}'], {
    encoding: 'utf8',
    timeout: 60_000,
  }).stdout.trim();
  const found = unshared('find', store, '-maxdepth', '5', '-name', name);
  return found ? found.split('\n') : [];
}
test(
  "a real build that is killed leaves nothing in Podman's store, and another build from the same base image keeps its container",
  { skip: podman, timeout: 300_000 },
  async (t) => {
    const killed = realBuild(t);
    const other = realBuild(t);
    await Promise.all([killed.started(), other.started()]);
    assert.equal(killed.left().length > 0, true, 'no container to look for');
    const others = other.left();
    for (const pid of killed.podman()) process.kill(pid, 'SIGKILL');
    assert.notEqual(await settled(killed.run), '');
    assert.deepEqual(killed.left(), []);
    assert.equal(lockFree(killed.lock), true);
    assert.deepEqual(other.left(), others);
    assert.equal(other.step().length, 1, 'the other build was stopped');
  },
);

test(
  'what a real build left because its supervisor was killed too is removed by the next run that takes the lock',
  { skip: podman, timeout: 300_000 },
  async (t) => {
    const build = realBuild(t);
    await build.started();
    for (const pid of supervisors(build.folder)) process.kill(pid, 'SIGKILL');
    await settled(build.run);
    // Nothing of ours is left to clean up after the build; timeout stops it at the limit.
    reachLimit(build.folder);
    await until(() => build.step().length === 0, 'the RUN step still ran');
    await until(() => lockFree(build.lock), 'the lock was still held');
    assert.equal(build.left().length > 0, true, 'nothing was left behind');
    assert.equal(
      await buildHoldingLock({ lock: build.lock, command: ['true'] }),
      '',
    );
    assert.deepEqual(build.left(), []);
  },
);

test(
  'a real build whose lock file was deleted while it ran still removes what it left, and leaves the file now at that path alone',
  { skip: podman, timeout: 300_000 },
  async (t) => {
    const build = realBuild(t);
    await build.started();
    rmSync(build.lock);
    const another = `worker-image-build-${'0'.repeat(16)}\n`;
    writeFileSync(build.lock, another);
    for (const pid of build.podman()) process.kill(pid, 'SIGKILL');
    assert.notEqual(await settled(build.run), '');
    assert.deepEqual(build.left(), []);
    assert.equal(readFileSync(build.lock, 'utf8'), another);
  },
);

test('a lock path that is a link is never written through: the build does not start', async (t) => {
  const { lock, folder } = setup(t);
  const target = join(folder, 'a-file-of-the-users');
  writeFileSync(target, 'untouched');
  symlinkSync(target, lock);
  assert.match(
    await buildHoldingLock({ lock, command: fake(folder, 'ok') }),
    /^build-supervisor: fd 3 is not /,
  );
  assert.deepEqual(started(folder), []);
  assert.equal(readFileSync(target, 'utf8'), 'untouched');
});

test("a build's name stays in the lock file until its tag is gone too: when untag fails, the next build tries again", async (t) => {
  const { lock } = setup(t);
  const bin = join(work, `bin-${(n += 1)}`);
  mkdirSync(bin);
  // A podman with the build's tag (the file `tag`) that cannot take it off while `broken` exists;
  // removing the container always works.
  writeFileSync(
    join(bin, 'podman'),
    `#!/bin/sh
cd "${bin}"
case "$1 $2" in
untag*) [ ! -e broken ] && rm tag ;;
"image exists") [ -e tag ] ;;
esac
`,
    { mode: 0o755 },
  );
  for (const file of ['tag', 'broken']) writeFileSync(join(bin, file), '');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const build = () => buildHoldingLock({ lock, env, command: ['true'] });

  assert.equal(await build(), '');
  assert.match(
    readFileSync(lock, 'utf8'),
    /^worker-image-build-[0-9a-f]{16}\n$/,
  );
  rmSync(join(bin, 'broken'));
  assert.equal(await build(), '');
  assert.equal(existsSync(join(bin, 'tag')), false);
  assert.equal(readFileSync(lock, 'utf8'), '');
});
