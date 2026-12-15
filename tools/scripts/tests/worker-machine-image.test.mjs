// ../crap-report/worker-machine-image.mjs's build lock: test files that start together build the
// worker machine's image once; the first to take the lock builds while the others wait. The lock
// is the kernel's (flock), held by the build's own processes, so it is free the moment the build
// ends however it ends, and it is held for as long as the build runs, even when the Node process
// that started it was killed. A stand-in build (fixtures/worker-machine-image/fake-build.mjs)
// takes podman's place; each test has a lock file of its own.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  buildHoldingLock,
  HELD,
} from '../crap-report/worker-machine-image.mjs';
import { tempFolder } from './temp-folder.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const FAKE = join(here, 'fixtures/worker-machine-image/fake-build.mjs');
const MODULE = join(here, '../crap-report/worker-machine-image.mjs');
const work = tempFolder('worker-machine-image-test-');

let n = 0;
/** A lock file and a folder for the stand-in builds' records, new for each test. */
function setup() {
  n += 1;
  const folder = join(work, `case-${n}`);
  mkdirSync(folder);
  return { lock: join(work, `lock-${n}`), folder };
}
const fake = (folder, mode) => [process.execPath, FAKE, folder, mode];
/** Process ids of the stand-in builds that started, from their records. */
const started = (folder) =>
  readdirSync(folder)
    .filter((f) => f.startsWith('started-'))
    .map((f) => Number(f.slice('started-'.length)));
const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Polls until check() is true; fails after 20 s. */
async function until(check, what) {
  const end = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > end) assert.fail(`${what} within 20 s`);
    await wait(20);
  }
}

test('with no other build, the build runs and its success is returned', async () => {
  const { lock, folder } = setup();
  assert.equal(
    await buildHoldingLock({ lock, command: fake(folder, 'ok') }),
    '',
  );
  assert.equal(started(folder).length, 1);
});

test("a failed build returns the build's last error line", async () => {
  const { lock, folder } = setup();
  assert.equal(
    await buildHoldingLock({ lock, command: fake(folder, 'fail') }),
    'Error: no such base image',
  );
});

test('of two runs started together, exactly one builds; the other is told the lock is held and runs nothing', async () => {
  const { lock, folder } = setup();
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

test('a build whose Node process was killed (SIGKILL) keeps the lock until it ends: no second build starts beside it; then the next run builds at once', async () => {
  const { lock, folder } = setup();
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

  const other = setup().folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    HELD,
  );
  assert.deepEqual(started(other), []);

  writeFileSync(join(folder, 'finish'), '');
  await until(() => !running(build), 'the build had not ended');
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    '',
  );
  assert.equal(started(other).length, 1);
});

test('a build killed with SIGKILL leaves no lock behind: the next run builds at once', async () => {
  const { lock, folder } = setup();
  const first = buildHoldingLock({ lock, command: fake(folder, 'hold') });
  await until(() => started(folder).length === 1, 'the build had not started');
  process.kill(started(folder)[0], 'SIGKILL');
  assert.equal(await first, 'exit 137');
  const other = setup().folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    '',
  );
});

test('a build past the limit is stopped with its whole process group, and the lock is free again', async () => {
  const { lock, folder } = setup();
  assert.match(
    await buildHoldingLock({
      lock,
      command: fake(folder, 'hold'),
      limitMs: 1000,
    }),
    /^no image after/,
  );
  const [build] = started(folder);
  await until(() => !running(build), 'the build was still running');
  assert.equal(existsSync(join(folder, 'finish')), false);
  const other = setup().folder;
  assert.equal(
    await buildHoldingLock({ lock, command: fake(other, 'ok') }),
    '',
  );
});
