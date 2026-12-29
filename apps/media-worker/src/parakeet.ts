import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { Recogniser, Recognition } from './recogniser';
import { StartError } from './stop-reason';

/**
 * Speech recognition with Parakeet TDT 0.6B v3 (PTR1), as the owner's Pi test ran it, once per
 * transcribe job: recognise.py and the models are beside the worker in the worker image (CWA-31,
 * apps/media-worker/image/). It prints one JSON line, checked here before anything uses it.
 */

/** The recogniser couldn't be started at all (`unshare` missing): not the file's fault. */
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
/**
 * recognise.py run by the worker itself, inside the worker image (apps/media-worker/image/), where
 * the Python packages and the model files are installed beside it. `unshare --user --net` gives it
 * a network namespace with nothing in it: the recogniser has no way to
 * send anything anywhere (onnxruntime's own telemetry included, also turned off). The child gets
 * no stdin, its stderr is dropped unread, and its environment holds only what Python needs: none
 * of the worker's settings, tokens or credential paths. It still runs as the worker's user, with
 * the worker's files in view, as the render's ffmpeg does.
 */
export class ParakeetRecogniser implements Recogniser {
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
 * The recogniser, once it is ready to run here (TC9). Otherwise a throw, so the worker doesn't
 * start rather than take transcribe jobs it would fail.
 */
export async function readyRecogniser(
  script: string,
  run: Runner = runCommand,
): Promise<Recogniser> {
  const recogniser = new ParakeetRecogniser(script, run);
  if (!(await recogniser.ready())) {
    throw new StartError(
      'TRANSCRIBE_ENABLED is true, but recognise.py or its Python packages are missing',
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
