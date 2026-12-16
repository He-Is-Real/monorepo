import { randomUUID } from 'node:crypto';
import type { Voice } from '../app/media';
import { runCommand } from './run-command';

/** media-worker's recogniser/smoke-test.sh's base: Debian's espeak-ng, pinned by digest. */
const SPEAKER_IMAGE =
  'docker.io/library/python:3.12.16-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016';
/** Speaking: Podman may first pull the image, and apt installs espeak-ng. */
const SPEAKER_WAIT_MS = 5 * 60_000;
/**
 * The speaker container's own lifetime, a little under SPEAKER_WAIT_MS: killing `podman run` at its
 * deadline leaves the container running, so Podman kills the container itself first.
 */
const SPEAKER_CONTAINER_S = SPEAKER_WAIT_MS / 1000 - 30;
/** Force-removing the speaker container. */
const REMOVE_WAIT_MS = 30_000;
/** Between two paragraphs: over the 0.4 s the transcript step starts a new one at (REQ-TRN-005). */
const PARAGRAPH_PAUSE = '<break time="700ms"/>';

export interface SpokenLine {
  /** The WAV file to write, a name in the folder. */
  file: string;
  voice: Voice;
  /** Plain words, a paragraph each (espeak-ng reads `<` and `&` as markup). */
  says: readonly string[];
}

const SPEAK_EACH = `
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq --no-install-recommends espeak-ng >/dev/null 2>&1
while [ $# -gt 0 ]; do
  espeak-ng -m -v "$2" -s "$3" -p "$4" -w "/out/$1" "$5"
  chmod 644 "/out/$1"
  shift 5
done`;

/** Speaks each line with espeak-ng into its WAV file in `folder`, in one throwaway container. */
export async function speak(
  folder: string,
  lines: readonly SpokenLine[],
): Promise<void> {
  const name = `heisreal-speaker-${randomUUID()}`;
  const speaking = runCommand(
    'podman',
    [
      'run',
      '--rm',
      '--name',
      name,
      '--timeout',
      String(SPEAKER_CONTAINER_S),
      '-v',
      `${folder}:/out:Z`,
      SPEAKER_IMAGE,
      'sh',
      '-c',
      SPEAK_EACH,
      'speak',
      ...lines.flatMap(({ file, voice, says }) => [
        file,
        voice.name,
        String(voice.wordsPerMinute),
        String(voice.pitch),
        says.join(` ${PARAGRAPH_PAUSE}`),
      ]),
    ],
    { what: 'speaking with espeak-ng', timeoutMs: SPEAKER_WAIT_MS },
  );
  // Whatever happened, leave no container behind; a failure to speak is the error that matters.
  try {
    await speaking;
  } catch (err) {
    await removeContainer(name).catch(() => undefined);
    throw err;
  }
  await removeContainer(name);
}

/** Force-removes the container `name`, if it is still there. */
async function removeContainer(name: string): Promise<void> {
  await runCommand(
    'podman',
    ['rm', '--force', '--ignore', '--time', '0', name],
    {
      what: 'removing the speaker container',
      timeoutMs: REMOVE_WAIT_MS,
    },
  );
}
