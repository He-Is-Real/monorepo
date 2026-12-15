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
// The build's name is $WORKER_IMAGE_BUILD. Its working container in Podman's store is called
// <name>-working-container and its tag of the base image localhost/<name>:base (BUILD_COMMAND);
// nothing else has them. The name is written to the lock file before the build starts and taken out
// once both are gone, which this process sees to after the group is empty and before it frees the
// lock. If this process is killed first, the name stays in the file and the next build to take the
// lock removes what it left. Only these exact names are ever removed.
//
// The build's group is only ever signalled as a group (kill(-group)), never one process id at a
// time, and only while /proc still shows a member in it. Linux does not give the group's number to
// a new process while any member of the group lives, so the signal reaches only the build.
//
// Exit status: the command's (timeout's: 124 at the limit); 1 with "the build was killed
// (<signal>)" when a signal ended it.
import { spawn, spawnSync } from 'node:child_process';
import {
  constants,
  fstatSync,
  ftruncateSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeSync,
} from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const LOCK_FD = 3;
const [lock, seconds, ...command] = process.argv.slice(2);

const own = process.env.WORKER_IMAGE_BUILD;

/**
 * The lock file open for writing the builds' names, or undefined when it is not the file held
 * here. It is in the shared temporary folder, so a link there is never followed and only a plain
 * file of this user's, with no other name, is written. Every read and write goes through this one
 * descriptor, so they reach the held file even if its path is deleted or made anew.
 */
function openHeldLock() {
  const held = fstatSync(LOCK_FD);
  let fd;
  try {
    fd = openSync(lock, constants.O_RDWR | constants.O_NOFOLLOW);
  } catch {
    return undefined;
  }
  const file = fstatSync(fd);
  const same = file.ino === held.ino && file.dev === held.dev;
  const plain =
    file.isFile() && file.uid === process.getuid() && file.nlink === 1;
  return same && plain ? fd : undefined;
}
const lockFile = openHeldLock();
if (lockFile === undefined) {
  console.error(
    `build-supervisor: fd ${LOCK_FD} is not ${lock}, or that is not a plain file of this user's`,
  );
  process.exit(1);
}

/** The builds' names in the lock file. */
function listedBuilds() {
  const text = Buffer.alloc(fstatSync(lockFile).size);
  readSync(lockFile, text, 0, text.length, 0);
  return text.toString().split('\n');
}
function listBuilds(names) {
  ftruncateSync(lockFile, 0);
  writeSync(lockFile, names.map((n) => `${n}\n`).join(''), 0);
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

const podman = (...args) =>
  spawnSync('podman', args, {
    stdio: 'ignore',
    timeout: 30_000,
    killSignal: 'SIGKILL',
  }).status;

/**
 * Removes what the builds named in the lock file left, and those in also → the names whose
 * container or tag is not confirmed gone, which stay in the file for the next build to try again.
 */
function removeLeftovers(...also) {
  const names = [...new Set([...listedBuilds(), ...also])].filter((n) =>
    /^worker-image-build-[0-9a-f]{16}$/.test(n),
  );
  return names.filter((name) => {
    const base = `localhost/${name}:base`;
    // With the name given twice, only that name is taken off the image.
    // untag also fails when there is no such tag; `image exists` answers 1 only then.
    const untagged =
      podman('untag', base, base) === 0 ||
      podman('image', 'exists', base) === 1;
    const removed = podman('rm', '-f', '-i', `${name}-working-container`) === 0;
    return !(untagged && removed);
  });
}

listBuilds([...removeLeftovers(), own]);

const timeout = spawn('timeout', ['-k', '5', seconds, ...command], {
  detached: true, // its own process group: the build's
  stdio: ['ignore', 'inherit', 'inherit', LOCK_FD],
});
const group = timeout.pid;

let stopping;
/** Kills what is left of the build's group until no member lives (a process stuck in the kernel may take a while), then removes what the build left in Podman's store. */
function stopGroup() {
  stopping ??= (async () => {
    while (groupLives(group)) {
      signalGroup(group, 'SIGKILL');
      await wait(50);
    }
    listBuilds(removeLeftovers(own));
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
