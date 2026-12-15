// Run by temp-folder.test.mjs, never by the suite (its name is not under tests/*.test.mjs): makes a
// folder with tempFolder, writes the folder's path and a newline to $TEMP_FOLDER_REPORT, then waits until the
// run is stopped.
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { tempFolder } from '../../temp-folder.mjs';

test('waits to be stopped', async () => {
  const folder = tempFolder('temp-folder-interrupted-');
  writeFileSync(process.env.TEMP_FOLDER_REPORT, `${folder}\n`);
  // A timer that keeps the process running; the promise never settles.
  await new Promise(() => setInterval(() => undefined, 1000));
});
