// Runs the worker machine's image build for ./worker-machine-image.mjs, holding the build lock
// until every process of the build has ended:
//
//   flock -n --no-fork <lock> node build-supervisor.mjs <lock> <seconds> <command> [args...]
//
// flock --no-fork becomes this process, so the lock file is open here as fd 3 (checked against
// <lock>). This process runs `timeout -k 5 <seconds> <command…>` in a new process group of its own
// (the build's group) and passes fd 3 to it: timeout, and the shell and podman after it, hold the
// lock too. So the lock is held while this process or any of them lives:
//   - this process killed (even SIGKILL): timeout and the build still hold the lock, and timeout
//     still stops the build at <seconds> (SIGTERM to its group, SIGKILL 5 s later);
//   - podman killed: a RUN step of a chroot build is in the build's group but holds no lock and has
//     nobody watching it; this process sees timeout end, then kills what is left of the group and
//     waits until it is empty before it exits and frees the lock.
// SIGTERM or SIGINT here goes on to the build's group as SIGTERM (timeout passes it on and sends
// SIGKILL 5 s later); then the same cleanup.
//
// The build's group is only ever signalled as a group (kill(-group)), never one process id at a
// time, and only while /proc still shows a member in it. Linux does not give the group's number to
// a new process while any member of the group lives, so the signal reaches only the build.
//
// Exit status: the command's (timeout's: 124 at the limit); 1 with "the build was killed
// (<signal>)" when a signal ended it.
import { spawn } from 'node:child_process';
import { fstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const LOCK_FD = 3;
const [lock, seconds, ...command] = process.argv.slice(2);

const lockFile = statSync(lock);
const held = fstatSync(LOCK_FD);
if (held.ino !== lockFile.ino || held.dev !== lockFile.dev) {
  console.error(`build-supervisor: fd ${LOCK_FD} is not ${lock}`);
  process.exit(1);
}

/** The process group of a living process from /proc, or undefined once it is gone or a zombie. */
function groupOf(pid) {
  let text;
  try {
    text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return undefined;
  }
  // "pid (comm) state ppid pgrp …": comm may hold spaces and brackets, so read after the last ")".
  const [state, , pgrp] = text.slice(text.lastIndexOf(')') + 2).split(' ');
  if (state === 'Z' || state === 'X') return undefined; // ended, waiting to be reaped
  return Number(pgrp);
}

/** Whether any living process is still in the group. */
const groupLives = (group) =>
  readdirSync('/proc').some((n) => /^\d+$/.test(n) && groupOf(n) === group);

const signalGroup = (group, signal) => {
  try {
    process.kill(-group, signal);
  } catch {
    // the group has ended
  }
};

const timeout = spawn('timeout', ['-k', '5', seconds, ...command], {
  detached: true, // its own process group: the build's
  stdio: ['ignore', 'inherit', 'inherit', LOCK_FD],
});
const group = timeout.pid;

let stopping;
/** Kills what is left of the build's group until no member lives (a process stuck in the kernel may take a while). */
function stopGroup() {
  stopping ??= (async () => {
    while (groupLives(group)) {
      signalGroup(group, 'SIGKILL');
      await wait(50);
    }
  })();
  return stopping;
}

let interrupted;
for (const [signal, code] of [
  ['SIGTERM', 143],
  ['SIGINT', 130],
]) {
  process.on(signal, () => {
    interrupted ??= code;
    signalGroup(group, 'SIGTERM');
  });
}
timeout.on('error', async (e) => {
  console.error(e.message);
  await stopGroup();
  process.exit(1);
});
timeout.on('exit', async (code, signal) => {
  await stopGroup();
  if (interrupted) process.exit(interrupted);
  if (signal) {
    console.error(`the build was killed (${signal})`);
    process.exit(1);
  }
  process.exit(code);
});
