// ../crap-report/worker-machine-image.mjs's build lock: test files that start together build the
// worker machine's image once, the first to take the lock building it while the others wait. A
// lock left behind by a build that was killed (its process gone) must not hold the next run.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { takeLock } from '../crap-report/worker-machine-image.mjs';
import { tempFolder } from './temp-folder.mjs';

const work = tempFolder('worker-machine-image-test-');
let n = 0;
const lockPath = () => join(work, `lock-${(n += 1)}`);

/** A process id that no process has any more: a process that has ended. */
function endedPid() {
  const r = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], {
    encoding: 'utf8',
  });
  return Number(r.stdout.trim());
}

/** A lock folder as another process left it: owner pid, made ageMs ago. */
function leftLock(owner, ageMs = 0) {
  const lock = lockPath();
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner'), `${owner}\n`);
  const then = new Date(Date.now() - ageMs);
  utimesSync(lock, then, then);
  return lock;
}

test('the first run takes a free lock, and the lock names it as owner', () => {
  const lock = lockPath();
  assert.equal(takeLock(lock), true);
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8'), `${process.pid}\n`);
});

test('a lock held by a running process is not taken: that run is still building', () => {
  // This test's parent process: running for as long as this test runs.
  assert.equal(takeLock(leftLock(process.ppid)), false);
});

test('a fresh lock left by a build that was killed (its process ended) is taken over at once, not after 5 minutes', () => {
  assert.equal(takeLock(leftLock(endedPid())), true);
});

test('a lock past the 5-minute limit is taken over, whoever holds it', () => {
  assert.equal(takeLock(leftLock(process.ppid, 6 * 60 * 1000)), true);
});
