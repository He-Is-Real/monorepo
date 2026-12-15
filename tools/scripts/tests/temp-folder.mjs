// Temporary folders for the script tests, removed when the test file ends, and also when the run is
// stopped with Ctrl-C (SIGINT) or SIGTERM. node:test's after() hooks do not run when a signal stops
// the process, so a folder made with mkdtempSync alone stays in the temporary directory after an
// interrupted run. Every test file makes its folders here (temp-folder.test.mjs checks that no
// test file calls tmpdir() itself); a test may still remove its own folder early.
//
// Other cleanup that must also run on a signal (worker-machine.mjs's containers) registers with
// onStop, so one handler runs all of it before the process exits: two handlers that each call
// process.exit would leave the second one's work undone.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

const folders = new Set();
const cleanups = [];
let stopping = false;

function stop() {
  for (const fn of cleanups) {
    try {
      fn();
    } catch {
      // The next cleanup still runs; a folder that cannot be removed is no reason to keep others.
    }
  }
  for (const folder of folders) {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // A file another user owns (Podman's); the others still go.
    }
  }
  folders.clear();
}

for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  // on, not once: node --test passes the signal on to the test file's process, which then gets
  // it twice (Ctrl-C reaches it directly too); with once, the second one would stop the process
  // while the folders are still being removed. A signal during the cleanup is ignored.
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    stop();
    process.exit(code);
  });
}
after(stop);

/** Runs fn when the test file ends or is stopped by SIGINT or SIGTERM, before the folders go. */
export function onStop(fn) {
  cleanups.push(fn);
}

/** A new folder in the temporary directory, named prefix + random letters; removed as above. */
export function tempFolder(prefix) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  folders.add(folder);
  return folder;
}
