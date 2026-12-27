/**
 * A file on this machine to its transcript and captions, exactly as a transcribe job makes them
 * from a story's: one JSON line, `{ transcript, captions: { language, vtt } }`. For dev's test
 * clips (dev-seed's transcribe-media); never part of the worker.
 *
 *   node -r @swc-node/register apps/media-worker/src/transcribe-file.ts <worker image> <file>
 */
import { basename, dirname, resolve } from 'node:path';
import { parseTranscript } from '@heisreal/contracts/transcript';
import { toWebVtt } from './captions';
import { parseRecognition, runCommand } from './parakeet';
import type { Recognition } from './recogniser';
import { captionLanguage } from './transcribe-job';
import { toParagraphs } from './transcript-rules';

/** A clip is seconds long; the seed's own limit for this whole command is 5 minutes. */
const LIMIT_S = 4 * 60;

/**
 * The speech in `file`, by recognise.py inside the worker image, which must be on this machine:
 * no network, a read-only root, no capabilities and only the file's folder, read-only. It runs as
 * nobody, whom Podman maps to this user, so it can read what this user can.
 */
async function recognise(image: string, file: string): Promise<Recognition> {
  const r = await runCommand(
    'podman',
    [
      'run',
      '--rm',
      '--log-driver=none',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--tmpfs=/tmp',
      '--cap-drop=all',
      '--security-opt=no-new-privileges',
      '--userns=keep-id:uid=65534,gid=65534',
      // Podman stops the container itself too, should this process go first.
      `--timeout=${LIMIT_S}`,
      '-v',
      `${dirname(file)}:/in:ro,Z`,
      '--entrypoint=python3',
      image,
      '-I',
      '/opt/recogniser/recognise.py',
      `/in/${basename(file)}`,
    ],
    { timeoutMs: (LIMIT_S + 10) * 1000, maxStdout: 16 * 1024 * 1024 },
  );
  if (r.code !== 0) {
    throw new Error(
      `the recogniser stopped with ${r.startError ?? r.code ?? 'a timeout'}`,
    );
  }
  return parseRecognition(r.stdout);
}

async function main([image, file]: string[]): Promise<void> {
  if (!image || !file) throw new Error('give the worker image and a file');
  const { segments, language } = await recognise(image, resolve(file));
  const transcript = parseTranscript(toParagraphs(segments, language));
  console.log(
    JSON.stringify({
      transcript,
      captions: {
        language: captionLanguage(language),
        vtt: toWebVtt(segments),
      },
    }),
  );
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`transcribe-file failed: ${(err as Error).message}`);
  process.exit(1);
});
