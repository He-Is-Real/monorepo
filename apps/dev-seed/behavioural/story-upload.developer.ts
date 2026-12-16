import { expect, test } from '@heisreal/policy-watch';
import {
  asPerson,
  cleanUp,
  PROCESSING_WAIT_MS,
  startVideoStory,
  stream,
  submitForReview,
  watchShare,
} from './share-story';
import { runCommand } from '../src/media/run-command';

// A video story end to end on dev (M2 plan PR 7): a Clerk test user shares a real 2-second clip
// at /share, which api-user creates at Bunny Stream and signs, the browser uploads by TUS and
// submit checks; the story is then pending with that video, titled with the story id only.
// Developer-run, like the upload spike (`pnpm nx run dev-seed:upload-spike`): it reads the Stream
// library key to check the video, which CI's behavioural job can't. Needs ffmpeg with
// libx264 and your gcloud ADC. The test user and how it shares: share-story.ts.
// What's left behind: nothing of the story. The test deletes it as the person
// would, which deletes its video at Bunny, and deletes the video itself if anything failed
// before that. A Stream video has no storage folder to remove (the empty-folder finding is the
// images zone's).

test('a test user shares a 2-second video: it reaches Bunny, and the story is pending with it', async ({
  page,
}, info) => {
  test.setTimeout(PROCESSING_WAIT_MS + 6 * 60_000);
  const clip = info.outputPath('story.mp4');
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
      'testsrc2=size=320x180:rate=12:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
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
      '-shortest',
      '-movflags',
      '+faststart',
      clip,
    ],
    { what: 'making the 2-second clip', timeoutMs: 2 * 60_000 },
  );
  const shared = watchShare(page);
  try {
    const { storyId, videoId } = await startVideoStory(
      page,
      shared,
      clip,
      'Behavioural upload test',
    );

    // Bunny has the video, titled with the story id only.
    const video = (await (await stream(`/videos/${videoId}`)).json()) as {
      title: string;
    };
    expect(video.title).toBe(storyId);

    await submitForReview(page, videoId);

    // The story is pending, with that video, as api-user has it.
    const story = await asPerson(page, `/v1/account/stories/${storyId}`);
    expect(story.body).toMatchObject({
      status: 'pending',
      primaryFormat: 'video',
      media: [{ format: 'video' }],
    });
  } finally {
    await cleanUp(page, shared);
  }
});
