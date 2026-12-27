import { spawn } from 'node:child_process';
import { basename, dirname, isAbsolute } from 'node:path';
import type { Recogniser, Recognition } from './recogniser';
import type { RecogniserSetting } from './settings';

/**
 * Speech recognition with Parakeet TDT 0.6B v3 (PTR1), as the owner's Pi test ran it, in one of
 * two ways, each once per transcribe job and each printing one JSON line (recognise.py), checked
 * here before anything uses it:
 *
 * - ParakeetRecogniser, on a developer's PC (tools/scripts/media-worker.sh): the recogniser image
 *   (apps/media-worker/recogniser/, ghcr.io/he-is-real/media-recogniser), started with Podman. The
 *   container runs as nobody and gets no network, a read-only root, no capabilities and only the
 *   job's folder, read-only. `--pull=never`: the image is pulled when the worker starts, never
 *   mid-job.
 * - LocalParakeetRecogniser, inside the worker image on a worker machine (CWA-31: one image with
 *   every job's tools, apps/media-worker/image/): recognise.py and the models are beside the
 *   worker, so it runs as a child process, in a network namespace of its own (no network, as in
 *   the image) and with a bare environment.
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
  limits: {
    timeoutMs: number;
    maxStdout: number;
    /** The child's whole environment; the worker's own when not given. */
    env?: NodeJS.ProcessEnv;
  },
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

/** How the container is started, for a job and for the check at start-up. */
const CONTAINER = [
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
  // In the container it runs as nobody (65534), which Podman maps to the worker's own user, so
  // it can still read the job's folder, private to that user (0700).
  '--userns=keep-id:uid=65534,gid=65534',
];
/** Fails unless the container runs as nobody. */
const USER_CHECK =
  'import os; assert (os.getuid(), os.getgid()) == (65534, 65534)';

export class ParakeetRecogniser implements Recogniser {
  constructor(
    private readonly image: string,
    private readonly run: Runner = runCommand,
  ) {
    if (!isImageName(image))
      throw new Error('The recogniser image is malformed');
  }

  /**
   * Whether the image is on this machine and Podman can start it as a job does, as nobody: a
   * Podman older than 4.3, or a user without subordinate ids, can't. The first start of a version
   * copies the image for that user, which can take minutes.
   */
  async ready(): Promise<boolean> {
    const r = await this.run(
      'podman',
      [...CONTAINER, '--entrypoint=python', this.image, '-c', USER_CHECK],
      { timeoutMs: 10 * 60_000, maxStdout: 1024 },
    );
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
      ...CONTAINER,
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
 * recognise.py run by the worker itself, inside the worker image (apps/media-worker/image/), where
 * the Python packages and the model files are installed beside it. `unshare --user --net` gives it
 * a network namespace with nothing in it, as the separate image had: the recogniser has no way to
 * send anything anywhere (onnxruntime's own telemetry included, also turned off). The child gets
 * no stdin, its stderr is dropped unread, and its environment holds only what Python needs: none
 * of the worker's settings, tokens or credential paths. It still runs as the worker's user, with
 * the worker's files in view, as the render's ffmpeg does.
 */
export class LocalParakeetRecogniser implements Recogniser {
  constructor(
    private readonly script: string,
    private readonly run: Runner = runCommand,
  ) {
    if (!isAbsolute(script))
      throw new Error('The recogniser script must be an absolute path');
  }

  /**
   * Whether the recogniser can run here as a job runs it: its own network namespace, Python, the
   * recogniser's packages and the script.
   */
  async ready(): Promise<boolean> {
    const r = await this.run(
      'unshare',
      [...ISOLATE, 'python3', '-I', '-c', READY_CHECK, this.script],
      { timeoutMs: 60_000, maxStdout: 1024, env: this.env() },
    );
    return r.code === 0;
  }

  async recognise(soundFile: string): Promise<Recognition> {
    const r = await this.run('unshare', this.args(soundFile), {
      timeoutMs: RECOGNISE_TIMEOUT_MS,
      maxStdout: MAX_STDOUT,
      env: this.env(),
    });
    if (r.startError) throw new RecogniserUnavailable(r.startError);
    if (r.code !== 0) {
      throw new Error(`The recogniser stopped with ${r.code ?? 'a timeout'}`);
    }
    return parseRecognition(r.stdout);
  }

  /** `-I`: Python ignores PYTHON* variables and the script's folder on its import path. */
  args(soundFile: string): string[] {
    return [...ISOLATE, 'python3', '-I', this.script, soundFile];
  }

  /** Only what Python, ffmpeg and onnxruntime need. */
  private env(): NodeJS.ProcessEnv {
    const keep = ['PATH', 'TMPDIR', 'PARAKEET_DIR', 'SILERO_DIR', 'LANG'];
    const env: NodeJS.ProcessEnv = {
      HF_HUB_OFFLINE: '1',
      // onnxruntime's Linux builds send usage events to Microsoft unless this is set.
      ORT_DISABLE_TELEMETRY: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUNBUFFERED: '1',
    };
    for (const name of keep) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    return env;
  }
}

/** A user namespace (no privilege needed) holding a network namespace with no interface up. */
const ISOLATE = ['--user', '--net', '--'];

/**
 * The recogniser the setting names, once it is ready to run here (TC9). Otherwise a throw, so the
 * worker doesn't start rather than take transcribe jobs it would fail.
 */
export async function readyRecogniser(
  setting: RecogniserSetting,
  run: Runner = runCommand,
): Promise<Recogniser> {
  const local = 'script' in setting;
  const recogniser = local
    ? new LocalParakeetRecogniser(setting.script, run)
    : new ParakeetRecogniser(setting.image, run);
  if (!(await recogniser.ready())) {
    throw new Error(
      local
        ? 'TRANSCRIBE_ENABLED is true, but recognise.py or its Python packages are missing'
        : 'TRANSCRIBE_ENABLED is true, but the recogniser image is not on this machine or Podman cannot start it (docs/runbooks/media.md, "Transcription on or off")',
    );
  }
  return recogniser;
}

/** Imports what recognise.py needs and checks the script is a file, without loading the models. */
const READY_CHECK =
  'import os, sys, onnx_asr, onnxruntime, py3langid; sys.exit(0 if os.path.isfile(sys.argv[1]) else 1)';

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
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      ...(limits.env ? { env: limits.env } : {}),
    });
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
