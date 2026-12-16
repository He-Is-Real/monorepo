import { expect, type Page, test } from '@heisreal/policy-watch';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { captionFile, printTimes, secondsUntil } from './caption-file';
import {
  devDatabaseViewer,
  storedCaptionsLanguage,
  storedParagraphs,
} from './dev-database';
import { expectNoDeployUnderWay, failingOnReset } from './dev-reset';
import { approve, takeDown } from './moderate';
import { runCommand } from './run-command';
import {
  cleanUp,
  PROCESSING_WAIT_MS,
  startVideoStory,
  stream,
  submitForReview,
  watchShare,
} from './share-story';
import { signInAsStaff } from './staff-session';

// The full caption test (DVT2): a spoken video story is transcribed on dev, end to end
// (docs/runbooks/media.md, "Transcripts and captions"), and its captions are at Bunny only while it
// is published (TC13 to TC16). Nobody clicks anything:
// - the test user shares a few seconds of clear speech at /share and sends it for review; once Bunny
//   has processed it, the database opens a transcribe job, a worker with transcription on (the
//   Raspberry Pi, REQ-TRN-019) recognises the speech, and the result writer stores the transcript
//   and the captions on the story's file, sending nothing to Bunny;
// - while the story waits for review, Bunny lists no captions and the caption URL answers 404;
// - the Moderator test account (staff-session.ts) approves it in /moderation, and the test prints how
//   long until the captions are readable. No one can approve a story within an hour of its upload
//   link (REQ-MOD-088), so the test waits for that first;
// - the Moderator takes it down, and the test prints how long until Bunny stops listing the
//   captions, until its storage stops serving them, and until a viewer stops getting them (Bunny's
//   CDN never caches captions, TC17).
// Those figures are the owner's (TC13: "log the metrics"; TC14: "feedback on the performance of
// this and how quickly the captions disaapear from bunny").
// How to run it, what it needs and when: apps/dev-seed/README.md, "The full caption test".
// "Download my data" allows 2 exports an hour per address (dataExport in
// libs/http/src/lib/rate-limit/limits.ts), so the test exports once, at the end.
// What's left behind: nothing of the story (share-story.ts, cleanUp).

/** Spoken by espeak-ng; the words below come out of Parakeet reliably (smoke-test.sh). */
const SENTENCE =
  'Hello. This is a test of the speech recogniser. It runs on the Raspberry Pi.';
const HEARD = ['hello', 'test', 'raspberry'];
/** smoke-test.sh's base: Debian's espeak-ng, pinned by digest. */
const SPEAKER_IMAGE =
  'docker.io/library/python:3.12.16-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016';
/**
 * From sending to the transcript and captions stored: Bunny's processing, the queue and the
 * recogniser on the Pi, which takes about as long as the file plays once its model is loaded:
 * minutes, not seconds.
 */
const TRANSCRIPT_WAIT_MS = 20 * 60_000;
/** An upload link lasts an hour (REQ-MOD-089), and a minute for clocks that differ. */
const APPROVABLE_AFTER_MS = 61 * 60_000;
/**
 * How long after a decision the test watches the caption file. Bunny answers in seconds, in its
 * storage and to a viewer (caption-file.ts).
 */
const CAPTION_WATCH_MS = 2 * 60_000;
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

test('a spoken video story’s captions are stored when it is sent for review and are at Bunny only while it is published (REQ-TRN-010, REQ-TRN-013, REQ-TRN-022)', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(
    PROCESSING_WAIT_MS +
      TRANSCRIPT_WAIT_MS +
      APPROVABLE_AFTER_MS +
      2 * CAPTION_WATCH_MS +
      10 * 60_000,
  );
  await expectNoDeployUnderWay();
  const clip = info.outputPath('story.mp4');
  await makeSpokenClip(info.outputPath('speech.wav'), clip);
  const shared = watchShare(page);
  const viewer = await devDatabaseViewer();
  try {
    await failingOnReset(viewer.db, async () => {
      const { storyId, videoId } = await startVideoStory(
        page,
        shared,
        clip,
        'Behavioural transcript test',
      );
      const uploadedAt = Date.now();
      await submitForReview(page, videoId);
      const sentAt = Date.now();
      console.log(`story ${storyId}, video ${videoId}: sent for review`);

      // The transcript and the captions are stored on the story's file (read-only: the export
      // allows only 2 an hour, so it is not the thing to poll).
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
            if (paragraphs === 0) return 'the video has no transcript yet';
            return (
              (await storedCaptionsLanguage(viewer.db, storyId, videoId)) ??
              'a transcript but no captions'
            );
          },
          {
            message:
              'the transcript and captions stored on dev (is a worker with transcription on running?)',
            timeout: TRANSCRIPT_WAIT_MS,
            intervals: [15_000],
          },
        )
        .toBe('en');
      console.log(
        `transcript and captions stored ${Math.round((Date.now() - sentAt) / 1000)} s after sending`,
      );

      // While it waits for review, nothing is at Bunny (TC13). Bunny's own transcription never
      // ran on it (it would add its own tracks and set smartGenerateStatus).
      const waiting = await video(videoId);
      expect(waiting.captions, 'captions at Bunny while waiting').toEqual([]);
      expect(waiting.smartGenerateStatus).toBeNull();
      const captions = captionFile(new URL(waiting.playlistUrl).host, videoId);
      expect(await captions.stored(), 'the caption file while waiting').toBe(
        404,
      );

      const approvableIn = uploadedAt + APPROVABLE_AFTER_MS - Date.now();
      if (approvableIn > 0) {
        console.log(
          `waiting ${Math.ceil(approvableIn / 60_000)} minutes: a story can't be approved within an hour of its upload`,
        );
        await new Promise((r) => setTimeout(r, approvableIn));
      }

      // Approved: api-admin puts the captions at Bunny in the same request.
      const moderator = await (await browser.newContext()).newPage();
      await signInAsStaff(moderator, 'Moderator');
      const approved = await approve(moderator, storyId);
      const up = await secondsUntil(approved, CAPTION_WATCH_MS, {
        'listed at Bunny': async () =>
          (await video(videoId)).captions.some((c) => c.srclang === 'en'),
        stored: async () => (await captions.stored()) === 200,
        'readable as a viewer fetches them': async () =>
          (await captions.viewer()) === 200,
      });
      printTimes('Approve', up, CAPTION_WATCH_MS);
      expect(
        up['readable as a viewer fetches them'],
        'captions after approval',
      ).not.toBeNull();
      const vtt = await (
        await fetch(captions.url, { redirect: 'error' })
      ).text();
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

      // Taken down: api-admin deletes them at Bunny. How long until no one can read them.
      const hidden = await takeDown(moderator, storyId);
      const gone = await secondsUntil(hidden, CAPTION_WATCH_MS, {
        'no longer listed at Bunny': async () =>
          (await video(videoId)).captions.length === 0,
        'no longer stored': async () => (await captions.stored()) === 404,
        'no longer readable as a viewer fetches them': async () =>
          (await captions.viewer()) === 404,
      });
      printTimes('Take down', gone, CAPTION_WATCH_MS);
      expect(
        gone['no longer listed at Bunny'],
        'captions deleted at Bunny',
      ).not.toBeNull();
      expect(
        gone['no longer stored'],
        'the caption file deleted at Bunny',
      ).not.toBeNull();
      expect(
        gone['no longer readable as a viewer fetches them'],
        'captions no longer readable as a viewer fetches them (TC17)',
      ).not.toBeNull();

      // The person gets the transcript from "Download my data": one export.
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
    });
  } finally {
    await viewer.close();
    await cleanUp(page, shared);
  }
});
