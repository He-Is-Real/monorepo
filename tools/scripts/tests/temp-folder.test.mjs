// ./temp-folder.mjs: the script tests' temporary folders go when a run is stopped with Ctrl-C, not
// only when it ends (node:test's after() hooks do not run on a signal), and every test file makes
// its folders there.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));

/** Polls until check() is true; fails after limitMs (a run that never made its folder). */
async function until(check, what, limitMs = 30_000) {
  const end = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() > end) assert.fail(`${what} after ${limitMs / 1000} s`);
    await wait(50);
  }
}

/** This environment without the outer run's test context (a nested run would report to it). */
function runEnv(report) {
  const env = { ...process.env, TEMP_FOLDER_REPORT: report };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

for (const [signal, how] of [
  ['SIGINT', 'with Ctrl-C (SIGINT to the whole run)'],
  ['SIGTERM', 'with SIGTERM'],
]) {
  test(`a test run stopped ${how} removes the test's temporary folder`, async () => {
    const report = join(tempFolder('temp-folder-test-'), 'folder');
    // detached: its own process group, so the signal reaches node --test and its test-file
    // process together, as Ctrl-C in a terminal does.
    const run = spawn(
      process.execPath,
      ['--test', join(here, 'fixtures/temp-folder/interrupted.test.mjs')],
      { detached: true, stdio: 'ignore', env: runEnv(report) },
    );
    const ended = new Promise((done) => run.on('close', done));
    try {
      // The file exists a moment before its text does: wait for the whole path.
      const written = () =>
        existsSync(report) && readFileSync(report, 'utf8').endsWith('\n');
      await until(written, 'the test had made no folder');
      const folder = readFileSync(report, 'utf8').trim();
      assert.ok(existsSync(folder));
      process.kill(-run.pid, signal);
      await ended;
      // node --test may end before its test file's process has finished removing the folder.
      await until(
        () => !existsSync(folder),
        `${folder} is still there`,
        10_000,
      );
    } finally {
      try {
        process.kill(-run.pid, 'SIGKILL');
      } catch {
        // already ended
      }
    }
  });
}

test('no script test makes a temporary folder of its own; each uses tempFolder, which Ctrl-C cleans up', () => {
  const own = readdirSync(here)
    .filter((f) => f.endsWith('.mjs') && f !== 'temp-folder.mjs')
    .filter((f) => /\btmpdir\(\)/.test(readFileSync(join(here, f), 'utf8')));
  assert.deepEqual(own, []);
});
