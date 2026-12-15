// A stand-in for `podman build`, run by worker-machine-image.test.mjs through buildHoldingLock:
//   node fake-build.mjs <folder> <mode>
// It first writes <folder>/started-<pid>, then by mode: ok exits 0; fail prints an error line and
// exits 1; hold runs until <folder>/finish exists, then exits 0.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, mode] = process.argv.slice(2);
writeFileSync(join(folder, `started-${process.pid}`), '');
if (mode === 'fail') {
  console.error('STEP 1/3: pulling\nError: no such base image');
  process.exit(1);
}
if (mode === 'hold') {
  const check = setInterval(() => {
    if (existsSync(join(folder, 'finish'))) {
      clearInterval(check);
      process.exit(0);
    }
  }, 20);
}
