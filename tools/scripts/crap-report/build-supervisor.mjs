// Runs the worker machine's image build for ./worker-machine-image.mjs and stays until every
// process the build started has ended:
//
//   node build-supervisor.mjs <command> [args...]
//
// It runs under flock and timeout, in the build's own process group, and holds the lock file it
// inherits from them. A RUN step of a podman build (chroot isolation) is a process of that group
// but not a child of podman's that ends with it: when podman itself is killed, the step goes on
// with nobody watching it. So when the command ends, however it ends, and when this process gets
// SIGTERM or SIGINT (timeout passes its signal to the whole group), it kills every other member of
// the group (SIGKILL) except timeout, waits until none is left, and only then exits. The lock is
// free only after that. Only timeout's last-resort SIGKILL to the whole group (5 s after its
// SIGTERM) can end this process first.
//
// Exit status: the command's; 1 with "the build was killed (<signal>)" when a signal ended it.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

/** A process's parent and process group from /proc, or undefined once it is gone or a zombie. */
function stat(pid) {
  let text;
  try {
    text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return undefined;
  }
  // "pid (comm) state ppid pgrp …": comm may hold spaces and brackets, so read after the last ")".
  const [state, ppid, pgrp] = text.slice(text.lastIndexOf(')') + 2).split(' ');
  if (state === 'Z' || state === 'X') return undefined; // ended, waiting to be reaped
  return { ppid: Number(ppid), pgrp: Number(pgrp) };
}

const self = stat(process.pid);
const group = self.pgrp;
const timeout = self.ppid;

/** The group's other living members: the build's processes, wherever they were reparented. */
function others() {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .filter(
      (pid) =>
        pid !== process.pid && pid !== timeout && stat(pid)?.pgrp === group,
    );
}

let stopping;
/** Kills the group's other members until none is left (a process stuck in the kernel may take a while). */
function stopOthers() {
  stopping ??= (async () => {
    for (;;) {
      const left = others();
      if (!left.length) return;
      for (const pid of left) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
      await wait(50);
    }
  })();
  return stopping;
}

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit' });
for (const [signal, code] of [
  ['SIGTERM', 143],
  ['SIGINT', 130],
]) {
  process.on(signal, async () => {
    await stopOthers();
    process.exit(code);
  });
}
child.on('error', async (e) => {
  console.error(e.message);
  await stopOthers();
  process.exit(1);
});
child.on('exit', async (code, signal) => {
  await stopOthers();
  if (signal) {
    console.error(`the build was killed (${signal})`);
    process.exit(1);
  }
  process.exit(code);
});
