import { expect, type Page, test } from '@heisreal/policy-watch';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { devDatabaseViewer, storedParagraphs } from './dev-database';
import { runCommand } from './run-command';
import {
  cleanUp,
  PROCESSING_WAIT_MS,
  startVideoStory,
  stream,
  submitForReview,
  watchShare,
} from './share-story';

// A spoken video story is transcribed on dev, end to end (docs/runbooks/media.md, "Transcripts
// and captions"): the test user shares a few seconds of clear speech at /share and sends it for
// review; once Bunny has processed it, the database opens a transcribe job, a worker with
// transcription on (the Raspberry Pi, REQ-TRN-019) recognises the speech, and the result writer
// adds the captions to the video at Bunny and stores the transcript. The test reads the captions
// as Bunny serves them, and the transcript as "Download my data" hands it to the person.
// Developer-run (`pnpm nx run dev-seed:upload-spike`): it reads the Stream library key, which
// CI's behavioural job can't, and needs a worker with transcription on to be running. Needs
// ffmpeg with libx264, Podman (espeak-ng speaks the sentence in a throwaway container, as
// apps/media-worker/recogniser/smoke-test.sh does), your gcloud ADC and the dev cluster's kubectl
// context (dev-database.ts: it waits for the stored transcript read-only, not through the export).
// "Download my data" allows 2 exports an hour per address (dataExport in
// libs/http/src/lib/rate-limit/limits.ts), so the test exports once, and so a third run within
// the hour fails at the export.
// What's left behind: nothing of the story (share-story.ts, cleanUp).

/** Spoken by espeak-ng; the words below come out of Parakeet reliably (smoke-test.sh). */
const SENTENCE =
  'Hello. This is a test of the speech recogniser. It runs on the Raspberry Pi.';
const HEARD = ['hello', 'test', 'raspberry'];
/** smoke-test.sh's base: Debian's espeak-ng, pinned by digest. */
const SPEAKER_IMAGE =
  'docker.io/library/python:3.12.16-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016';
/**
 * Bunny's processing, the queue and the recogniser on the Pi, which takes about as long as the
 * file plays once its model is loaded: minutes, not seconds.
 */
const CAPTIONS_WAIT_MS = 20 * 60_000;
/** From captions at Bunny to the transcript stored: one database write, retried on a conflict. */
const TRANSCRIPT_WAIT_MS = 3 * 60_000;
/** Speaking the sentence: Podman may first pull the image, and apt installs espeak-ng. */
const SPEAKER_WAIT_MS = 5 * 60_000;
/**
 * The speaker container's own lifetime, a little under SPEAKER_WAIT_MS: killing `podman run` at its
 * deadline leaves the container running, so Podman kills the container itself first.
 */
const SPEAKER_CONTAINER_S = SPEAKER_WAIT_MS / 1000 - 30;
/** Force-removing the speaker container. */
const REMOVE_WAIT_MS = 30_000;
/** ffmpeg makes a few seconds of video. */
const FFMPEG_WAIT_MS = 2 * 60_000;

interface StreamVideo {
  playlistUrl: string;
  captions: { srclang: string; label: string }[];
  smartGenerateStatus: unknown;
}

interface MyDataFile {
  uploads: {
    storyId: string;
    bunnyVideoId: string | null;
    transcript: { startMs: number; text: string }[] | null;
  }[];
}

/** Force-removes the container `name`, if it is still there. */
async function removeContainer(name: string) {
  await runCommand(
    'podman',
    ['rm', '--force', '--ignore', '--time', '0', name],
    {
      what: 'removing the speaker container',
      timeoutMs: REMOVE_WAIT_MS,
    },
  );
}

/** A few seconds of clear speech over a black picture, as `story.mp4` next to `wavPath`. */
async function makeSpokenClip(wavPath: string, clip: string) {
  const folder = dirname(wavPath);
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
      'set -e; export DEBIAN_FRONTEND=noninteractive; ' +
        'apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends espeak-ng >/dev/null 2>&1; ' +
        `espeak-ng -v en-gb -s 140 -w /out/speech.wav "$0"; chmod 644 /out/speech.wav`,
      SENTENCE,
    ],
    {
      what: 'speaking the sentence with espeak-ng',
      timeoutMs: SPEAKER_WAIT_MS,
    },
  );
  // Whatever happened, leave no container behind; a failure to speak is the error that matters.
  try {
    await speaking;
  } catch (err) {
    await removeContainer(name).catch(() => undefined);
    throw err;
  }
  await removeContainer(name);
  await runCommand(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:size=320x180:rate=12',
      '-i',
      wavPath,
      '-shortest',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '32',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-ac',
      '1',
      '-movflags',
      '+faststart',
      clip,
    ],
    { what: 'making the spoken clip', timeoutMs: FFMPEG_WAIT_MS },
  );
}

/**
 * The person's "Download my data" file, as /account hands it over. A refused export is a plain
 * 500 with no download (the limiter answers as any server error), most often because earlier runs
 * used the 2 an hour: say so rather than wait for a download that won't come.
 */
async function downloadMyData(page: Page): Promise<MyDataFile> {
  await page.goto('/account');
  const answered = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/v1/account/export' &&
      r.request().method() === 'GET',
    { timeout: 60_000 },
  );
  const download = page.waitForEvent('download', { timeout: 60_000 });
  // Awaited below only when the export answered 200.
  download.catch(() => undefined);
  await page.getByRole('button', { name: 'Download my data' }).click();
  const status = (await answered).status();
  expect(
    status,
    status === 500
      ? 'export limit reached: "Download my data" allows 2 exports an hour per address, and ' +
          'earlier runs may have used them; wait an hour and run again (or the export failed: ' +
          "read api-user's log)"
      : '"Download my data" export',
  ).toBe(200);
  return JSON.parse(
    await readFile(await (await download).path(), 'utf8'),
  ) as MyDataFile;
}

const video = async (videoId: string) =>
  (await (await stream(`/videos/${videoId}`)).json()) as StreamVideo;

test('a spoken video story sent for review gets captions at Bunny and a stored transcript (REQ-TRN-010, REQ-TRN-013)', async ({
  page,
}, info) => {
  test.setTimeout(
    PROCESSING_WAIT_MS + CAPTIONS_WAIT_MS + TRANSCRIPT_WAIT_MS + 10 * 60_000,
  );
  const clip = info.outputPath('story.mp4');
  await makeSpokenClip(info.outputPath('speech.wav'), clip);
  const shared = watchShare(page);
  try {
    const { storyId, videoId } = await startVideoStory(
      page,
      shared,
      clip,
      'Behavioural transcript test',
    );
    await submitForReview(page, videoId);
    const sentAt = Date.now();
    console.log(`story ${storyId}, video ${videoId}: sent for review`);

    // The captions reach the video at Bunny: one track, ours, in the language heard.
    await expect
      .poll(async () => (await video(videoId)).captions.length, {
        message:
          'captions at Bunny (is a worker with transcription on running?)',
        timeout: CAPTIONS_WAIT_MS,
        intervals: [15_000],
      })
      .toBeGreaterThan(0);
    console.log(
      `captions at Bunny ${Math.round((Date.now() - sentAt) / 1000)} s after sending`,
    );
    const atBunny = await video(videoId);
    expect(atBunny.captions.map((c) => c.srclang)).toEqual(['en']);
    // Bunny's own transcription never ran on it (it would add its own tracks and set this).
    expect(atBunny.smartGenerateStatus).toBeNull();

    // The WebVTT file as Bunny serves it, on the library's CDN host. Bunny's CDN token check
    // doesn't cover caption files: they load without a token (and not with the playlist's
    // token-in-path form), unlike the playlist and thumbnails.
    const captionsUrl = `https://${new URL(atBunny.playlistUrl).host}/${videoId}/captions/en.vtt`;
    // Listed on the video before its file reaches Bunny's storage: give it a moment.
    let vtt = '';
    await expect
      .poll(
        async () => {
          const res = await fetch(captionsUrl, { redirect: 'error' });
          vtt = res.status === 200 ? await res.text() : '';
          return res.status;
        },
        {
          message: 'the captions file',
          timeout: 3 * 60_000,
          intervals: [10_000],
        },
      )
      .toBe(200);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toMatch(
      /(\d\d:)?\d\d:\d\d\.\d{3} --> (\d\d:)?\d\d:\d\d\.\d{3}/,
    );
    const cues = vtt
      .split(/\r?\n/)
      .filter((l) => l && !l.includes('-->') && !/^(WEBVTT|\d+$)/.test(l))
      .join(' ');
    console.log(`caption words: ${cues}`);
    for (const word of HEARD) expect(cues.toLowerCase()).toContain(word);

    // The result writer adds the captions at Bunny before it stores the transcript (transcriptFor
    // in apps/workflow/src/app/transcribe.ts), and that write may be retried. Wait for it on the
    // story's file, read-only: the export allows only 2 an hour, so it is not the thing to poll.
    const viewer = await devDatabaseViewer();
    try {
      await expect
        .poll(
          async () => {
            const paragraphs = await storedParagraphs(
              viewer.db,
              storyId,
              videoId,
            );
            if (paragraphs === null)
              return 'the story has no file for the video';
            return paragraphs > 0
              ? 'stored'
              : 'the video has no transcript yet';
          },
          {
            message: `the transcript stored on dev within ${TRANSCRIPT_WAIT_MS / 60_000} minutes of the captions reaching Bunny`,
            timeout: TRANSCRIPT_WAIT_MS,
            intervals: [10_000],
          },
        )
        .toBe('stored');
    } finally {
      await viewer.close();
    }
    console.log(
      `transcript stored ${Math.round((Date.now() - sentAt) / 1000)} s after sending`,
    );

    // The person gets it from "Download my data": one export.
    const upload = (await downloadMyData(page)).uploads.find(
      (u) => u.storyId === storyId && u.bunnyVideoId === videoId,
    );
    expect(upload, 'the story’s video in "Download my data"').toBeDefined();
    const transcript = upload?.transcript ?? [];
    expect(
      transcript.length,
      'paragraphs in the exported transcript',
    ).toBeGreaterThan(0);
    const starts = transcript.map((p) => p.startMs);
    expect(starts.every(Number.isInteger)).toBe(true);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    const words = transcript.map((p) => p.text).join(' ');
    console.log(`transcript: ${words}`);
    for (const word of HEARD) expect(words.toLowerCase()).toContain(word);
  } finally {
    await cleanUp(page, shared);
  }
});
