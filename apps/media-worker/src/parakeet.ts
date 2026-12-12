import { spawn } from 'node:child_process';
import { basename, dirname } from 'node:path';
import type { Recogniser, Recognition } from './recogniser';

/**
 * Speech recognition with Parakeet TDT 0.6B v3 (PTR1), as the owner's Pi test ran it: the
 * recogniser image (apps/media-worker/recogniser/, ghcr.io/he-is-real/media-recogniser), started
 * with Podman once per transcribe job. The container gets no network, a read-only root, no
 * capabilities and only the job's folder, read-only; it prints one JSON line (recognise.py),
 * checked here before anything uses it. `--pull=never`: the image is pulled when the worker
 * starts (tools/scripts/media-worker.sh), never mid-job.
 */

/** Podman couldn't run the image at all (not installed, the image missing): not the file's fault. */
export class RecogniserUnavailable extends Error {
  constructor(readonly code: string) {
    super(`The speech recogniser can't run: ${code}`);
    this.name = 'RecogniserUnavailable';
  }
}

/** What running a command gave. `code` null: it was stopped (timed out) or couldn't start. */
export interface RunResult {
  code: number | null;
  stdout: string;
  /** Set when the command couldn't be started (ENOENT: not installed). */
  startError?: string;
}

export type Runner = (
  command: string,
  args: readonly string[],
  limits: { timeoutMs: number; maxStdout: number },
) => Promise<RunResult>;

/** The longest a recognition may run: Parakeet takes about 0.9 times a file's length on the Pi. */
const RECOGNISE_TIMEOUT_MS = 4 * 60 * 60_000;
/** One JSON line of segments: far more than the 200,000 characters a transcript may hold. */
const MAX_STDOUT = 16 * 1024 * 1024;
/** Podman's own exit codes: 125 Podman failed, 126 the command can't run, 127 not found. */
const PODMAN_FAILED = new Set([125, 126, 127]);

/** An image name: registry/path, then a tag or a digest. */
const IMAGE =
  /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)+(?::[A-Za-z0-9._-]{1,128}|@sha256:[0-9a-f]{64})$/;

export function isImageName(image: string): boolean {
  return IMAGE.test(image);
}

export class ParakeetRecogniser implements Recogniser {
  constructor(
    private readonly image: string,
    private readonly run: Runner = runCommand,
  ) {
    if (!isImageName(image))
      throw new Error('The recogniser image is malformed');
  }

  /** Whether the image is on this machine, so the worker can refuse to start without it. */
  async ready(): Promise<boolean> {
    const r = await this.run('podman', ['image', 'exists', this.image], {
      timeoutMs: 60_000,
      maxStdout: 1024,
    });
    return r.code === 0;
  }

  async recognise(soundFile: string): Promise<Recognition> {
    const r = await this.run('podman', this.args(soundFile), {
      timeoutMs: RECOGNISE_TIMEOUT_MS,
      maxStdout: MAX_STDOUT,
    });
    if (r.startError) throw new RecogniserUnavailable(r.startError);
    if (r.code !== null && PODMAN_FAILED.has(r.code)) {
      throw new RecogniserUnavailable(`podman_${r.code}`);
    }
    if (r.code !== 0) {
      throw new Error(`The recogniser stopped with ${r.code ?? 'a timeout'}`);
    }
    return parseRecognition(r.stdout);
  }

  /** `podman run` as the image's smoke test runs it (recogniser/smoke-test.sh). */
  args(soundFile: string): string[] {
    return [
      'run',
      '--rm',
      // Its stdout is the whole transcript: Podman's log driver (journald by default) would keep a
      // copy in the machine's journal after the job, and after the story's erasure. Node reads it.
      '--log-driver=none',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop=all',
      '--security-opt=no-new-privileges',
      // Podman stops the container itself too, should this process go first.
      `--timeout=${RECOGNISE_TIMEOUT_MS / 1000}`,
      '-v',
      `${dirname(soundFile)}:/in:ro,Z`,
      this.image,
      `/in/${basename(soundFile)}`,
    ];
  }
}

/**
 * The recogniser's JSON line as a {@link Recognition}, or a throw: exactly `language` (a code or
 * null) and `segments`, each with finite `start` ≤ `end` from 0 and a string `text`.
 */
export function parseRecognition(stdout: string): Recognition {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    // JSON.parse's own message quotes the text it read: part of the transcript.
    throw new Error('The recognition is not JSON');
  }
  if (!isObject(value) || !sameKeys(value, ['language', 'segments'])) {
    throw new Error('The recognition is not the expected object');
  }
  const { language, segments } = value;
  if (
    language !== null &&
    (typeof language !== 'string' || !/^[a-z]{2,3}$/.test(language))
  ) {
    throw new Error('The recognition has a malformed language');
  }
  if (!Array.isArray(segments)) {
    throw new Error('The recognition has no segment list');
  }
  return {
    language: language ?? undefined,
    segments: segments.map((s: unknown) => {
      if (
        !isObject(s) ||
        !sameKeys(s, ['end', 'start', 'text']) ||
        typeof s['text'] !== 'string' ||
        !isTime(s['start']) ||
        !isTime(s['end']) ||
        s['end'] < s['start']
      ) {
        throw new Error('The recognition has a malformed segment');
      }
      return { start: s['start'], end: s['end'], text: s['text'] };
    }),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const sameKeys = (o: object, keys: string[]) =>
  Object.keys(o).sort().join() === keys.join();
const isTime = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * Runs a command, keeping at most `maxStdout` of its output in memory, never logged. stderr is
 * dropped unread: the recogniser writes only a short reason there, but nothing of a story may reach
 * a log through it.
 */
export const runCommand: Runner = (command, args, limits) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), limits.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limits.maxStdout) {
        tooBig = true;
        child.kill('SIGKILL');
      } else chunks.push(chunk);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({
        code: null,
        stdout: '',
        startError: err.code ?? 'spawn_failed',
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code: tooBig ? null : code,
        stdout: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
