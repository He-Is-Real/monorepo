// A stand-in for `podman build`, run by worker-machine-image.test.mjs through buildHoldingLock:
//   node fake-build.mjs <folder> <mode>
// It first writes <folder>/started-<pid>, then by mode: ok exits 0; fail prints an error line and
// exits 1; hold starts a process of its own (as podman starts a RUN step's), which writes
// <folder>/step-<pid>, and both run until <folder>/finish exists, then exit 0.
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, mode] = process.argv.slice(2);
const untilFinished = (marker) => {
  writeFileSync(join(folder, `${marker}-${process.pid}`), '');
  const check = setInterval(() => {
    if (existsSync(join(folder, 'finish'))) {
      clearInterval(check);
      process.exit(0);
    }
  }, 20);
};
if (mode === 'step') {
  untilFinished('step');
} else {
  writeFileSync(join(folder, `started-${process.pid}`), '');
  if (mode === 'fail') {
    console.error('STEP 1/3: pulling\nError: no such base image');
    process.exit(1);
  }
  if (mode === 'hold') {
    spawn(process.execPath, [process.argv[1], folder, 'step'], {
      stdio: 'ignore',
    });
    untilFinished('holding');
  }
}
