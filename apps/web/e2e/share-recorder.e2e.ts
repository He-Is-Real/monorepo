import { writeFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow, shots } from './helpers';
import { STUB_USER_URL } from './servers';
import {
  FAKE_MEDIA,
  frame,
  heartOnThisDevice,
  imitate,
  person,
  recorderScreen,
  startRecording,
  step,
  timer,
  toUpload,
} from './recorder';

// The share page's recorder (BR1 B: our own recorder in the page, video and audio), on
// Chromium's fake camera and microphone, against the stub api-user and its stand-in for Bunny's
// TUS server. Each test is its own person. The iPhone-style failures are in
// share-recorder-apple.e2e.ts; a real phone is the manual list's
// (docs/runbooks/manual-release-tests.md).

test.use(FAKE_MEDIA);

/** One story's own address at api-user: where its title is saved. */
const STORY = /\/v1\/stories\/[^/]+$/;

/**
 * A new title our server doesn't take, so the story can't be saved and nothing of it can be sent:
 * from here until `page.unroute(STORY)`.
 */
async function titleNotSaved(page: Page) {
  await page.route(STORY, (route) =>
    route.request().method() === 'PATCH' ? route.abort() : route.fallback(),
  );
  await page.getByLabel('Title').fill('Recorded in the page, not saved');
}

/** Why a file isn't sent while the story can't be saved. */
const notSent = (page: Page) =>
  page
    .getByRole('alert')
    .filter({ hasText: 'couldn’t be saved yet, so the upload can’t start' });

test('the recorder fits the screen from the way in to the review, with 44 px targets', async ({
  page,
  request,
}, info) => {
  await person(page, request);
  await imitate(page);
  await toUpload(page);
  const fits = async (name: string) => {
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
    await shots(page, info.project.name, 'light', `share-recorder-${name}`, {
      signedIn: true,
    });
  };
  await expect(page.getByRole('button', { name: 'Record now' })).toBeVisible();
  await fits('entry');
  await page.getByRole('button', { name: 'Record now' }).click();
  await expect(recorderScreen(page, 'intro')).toBeVisible();
  await fits('intro');
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  await fits('ready');
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(timer(page)).toContainText('0:01');
  await fits('recording');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(recorderScreen(page, 'review')).toBeVisible();
  await fits('review');
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('a video recorded in the page uploads like a chosen file after “Use and upload this file”, with the length the recorder timed (REQ-SHR-144, REQ-SHR-145, REQ-SHR-146, REQ-SHR-147)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    const review = recorderScreen(page, 'review');
    await expect(review).toBeVisible();
    const shown = await review
      .getByText(/^Your recording, \d+:\d\d$/)
      .innerText();
    const seconds = Number(/(\d+):(\d\d)$/.exec(shown)?.[2]);
    // Nothing is asked for or sent before "Use and upload this file".
    expect((await me.uploads()).requests).toBe(0);
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    // MP4 in Chromium; WebM in a local Firefox run.
    await expect(
      page.getByText(/^Uploaded: Recording .+\.(mp4|webm)/),
    ).toBeVisible();
    const { requests, videos } = await me.uploads();
    expect(requests).toBe(1);
    expect(videos).toMatchObject([{ durationSeconds: seconds, done: true }]);
    expect(videos[0].contentType).toMatch(/^video\/(mp4|webm)$/);
    expect(videos[0].received).toBe(videos[0].length);
    expect(seconds).toBeGreaterThanOrEqual(1);
  });

  test('a recording over the size limit is refused before anything is asked for or uploaded (REQ-SHR-188, REQ-SHR-145)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { videoMaxBytes: 1024 });
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(
      page.getByRole('alert').filter({
        hasText: /^Your recording is .+ The most you can upload is 1 KB/,
      }),
    ).toBeVisible();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    expect(await me.uploads()).toMatchObject({ requests: 0, videos: [] });
  });

  test('“Record again” lets the take go and counts nothing; only “Use and upload this file” uploads (REQ-SHR-145)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('button', { name: 'Record again' }).click();
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(timer(page)).toContainText('0:01');
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    expect(await me.uploads()).toMatchObject({ requests: 0, videos: [] });
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    expect((await me.uploads()).videos).toHaveLength(1);
  });

  test('while recording only the camera, the timer, the time left and the buttons show; Flip goes once recording starts (REQ-SHR-148, REQ-SHR-153)', async ({
    page,
    request,
  }, info) => {
    // Flip is a phone's or tablet's; a computer has the Camera and Microphone lists instead
    // (share-recorder-devices.e2e.ts).
    test.skip(info.project.name !== 'phone-320', 'phones and tablets only');
    await person(page, request);
    // A second camera, so Flip is offered before recording.
    await page.addInitScript(() => {
      const md = navigator.mediaDevices;
      const real = md.enumerateDevices.bind(md);
      md.enumerateDevices = async () => {
        const all = await real();
        const cam = all.find((d) => d.kind === 'videoinput');
        return cam ? [...all, cam] : all;
      };
    });
    await imitate(page);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const preview = page.locator('[data-recorder-preview]');
    // The front camera first, its preview mirrored.
    await expect(preview).toHaveAttribute('data-mirrored', 'true');
    expect(
      await page.evaluate(
        () =>
          (
            (window as unknown as { __constraints: MediaStreamConstraints[] })
              .__constraints[0].video as MediaTrackConstraints
          ).facingMode,
      ),
    ).toEqual({ ideal: 'user' });
    await page.getByRole('button', { name: 'Flip camera' }).click();
    await expect(preview).toHaveAttribute('data-mirrored', 'false');
    await page.getByRole('button', { name: 'Flip camera' }).click();
    await expect(preview).toHaveAttribute('data-mirrored', 'true');
    await expect(recorderScreen(page, 'devices')).toHaveCount(0);
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(timer(page)).toContainText('0:01');
    await expect(page.getByRole('button', { name: 'Flip camera' })).toHaveCount(
      0,
    );
    const f = frame(page);
    await expect(f.getByRole('button')).toHaveText(['Pause', 'Stop']);
    await expect(f).toContainText(/14:5\d left/);
    // Nothing else of the step shows over the camera.
    await expect(f.getByRole('heading')).toHaveCount(0);
  });

  test('a video recording asks for 1080p at 8 Mbps (REQ-SHR-151)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    const asked = await page.evaluate(() => {
      const w = window as unknown as {
        __constraints: MediaStreamConstraints[];
        __recorderOptions: MediaRecorderOptions;
      };
      return {
        video: w.__constraints[0].video,
        bits: w.__recorderOptions.videoBitsPerSecond,
      };
    });
    expect(asked).toMatchObject({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
      bits: 8_000_000,
    });
  });

  test('pausing and resuming keeps one recording, and the timer leaves out the pause (REQ-SHR-149)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await page.clock.install();
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByText('Paused.', { exact: true })).toBeVisible();
    const before = await timer(page).innerText();
    await page.clock.fastForward('05:00');
    await expect(timer(page)).toHaveText(before);
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.getByRole('button', { name: 'Stop' }).click();
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    const { videos } = await me.uploads();
    expect(videos).toHaveLength(1);
    expect(videos[0].durationSeconds).toBeLessThan(60);
  });

  test('a minute before the limit a note shows, and at the limit it stops by itself and goes to the review (REQ-SHR-150)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { mediaMaxSeconds: 120 });
    await imitate(page);
    await page.clock.install();
    await toUpload(page);
    await startRecording(page);
    await expect(frame(page)).toContainText('1:5');
    await page.clock.fastForward('01:00');
    await expect(
      page.getByText('1 minute left. Recording stops at 2:00.'),
    ).toBeVisible();
    await page.clock.fastForward('01:00');
    const review = recorderScreen(page, 'review');
    await expect(review).toBeVisible();
    await expect(review).toContainText('Recording stopped at your time limit.');
    await expect(review).toContainText('Your recording, 2:00');
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    expect((await me.uploads()).videos[0].durationSeconds).toBe(120);
  });

  test('an audio story records sound alone (M4A, or Ogg in Firefox) and uploads it after “Use and upload this file” (REQ-SHR-144, REQ-SHR-147, REQ-SHR-148)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page, 'Audio');
    await startRecording(page, 'microphone');
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __constraints: MediaStreamConstraints[] })
            .__constraints[0],
      ),
    ).toEqual({ audio: true, video: false });
    await page.getByRole('button', { name: 'Stop' }).click();
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    // M4A in Chromium; Ogg in a local Firefox run, never WebM.
    await expect(
      page.getByText(/^Uploaded: Recording .+\.(m4a|ogg)/),
    ).toBeVisible();
    const { videos } = await me.uploads();
    expect(videos).toMatchObject([{ done: true }]);
    expect(videos[0].contentType).toMatch(/^audio\/(mp4|ogg)$/);
  });

  test('a browser that records audio only as WebM gets the other ways in, never a WebM recording (REQ-SHR-147, REQ-SHR-155)', async ({
    page,
    request,
  }, info) => {
    await person(page, request);
    await imitate(page, { types: ['audio/webm', 'audio/webm;codecs=opus'] });
    await toUpload(page, 'Audio');
    await page.getByRole('button', { name: 'Record now' }).click();
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked).toHaveAttribute('data-problem', 'unsupported');
    await expect(blocked.getByText('Choose a file')).toBeVisible();
    // The voice recorder app on a phone only: a computer's browser would open its files.
    await expect(
      blocked.getByText('Use your voice recorder app instead'),
    ).toHaveCount(info.project.name === 'phone-320' ? 1 : 0);
  });

  test('leaving with a recording asks first: Stay keeps it, Leave goes (REQ-SHR-152, REQ-SHR-053)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    const dialog = page.getByRole('dialog', {
      name: 'Leave without your recording?',
    });
    // Back.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(
      'hasn’t been sent. If you leave, it’s lost.',
    );
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    await expect(dialog).toBeHidden();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    // Save Draft and Exit.
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    // A link in the header.
    await page.locator('header a').first().click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    // Closing or reloading: the browser's own question.
    const asked = new Promise<string>((resolve) =>
      page.once('dialog', (d) => {
        resolve(d.type());
        void d.dismiss();
      }),
    );
    await page.close({ runBeforeUnload: true });
    expect(await asked).toBe('beforeunload');
    expect(page.isClosed()).toBe(false);
    await expect(recorderScreen(page, 'review')).toBeVisible();
    // Back, then Leave: the step before.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await dialog.getByRole('button', { name: 'Leave' }).click();
    await step(page, 'Prepare your story');
  });

  test('a recording whose upload can’t start stays at its review with the reason, still asked about before leaving, and “Use and upload this file” again sends it (REQ-SHR-145, REQ-SHR-152)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    const review = recorderScreen(page, 'review');
    await expect(review).toBeVisible();
    const use = page.getByRole('button', { name: 'Use and upload this file' });
    // No title: the story can't be saved, so nothing can be sent yet.
    await page.getByLabel('Title').fill('');
    await use.click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Give your story a title' }),
    ).toBeVisible();
    await expect(review).toBeVisible();
    // api-user refuses the upload request (a fault on our side).
    await page.getByLabel('Title').fill('Recorded in the page');
    const uploadUrl = /\/v1\/stories\/[^/]+\/upload-url$/;
    await page.route(uploadUrl, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
        }),
      }),
    );
    await use.click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Please try again' }),
    ).toBeVisible();
    await expect(review).toBeVisible();
    expect((await me.uploads()).videos).toHaveLength(0);
    // The recording is still only on this device: leaving still asks.
    const dialog = page.getByRole('dialog', {
      name: 'Leave without your recording?',
    });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    const asked = new Promise<string>((resolve) =>
      page.once('dialog', (d) => {
        resolve(d.type());
        void d.dismiss();
      }),
    );
    await page.close({ runBeforeUnload: true });
    expect(await asked).toBe('beforeunload');
    // Once api-user answers again, the same recording goes.
    await page.unroute(uploadUrl);
    await use.click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    expect((await me.uploads()).videos).toMatchObject([{ done: true }]);
  });

  test('a recording refused for newer terms, then “Try again” after going back, uploads once and the review closes (REQ-SHR-145, REQ-CON-025)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    await me.agreements({ terms: 1 });
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    const review = recorderScreen(page, 'review');
    const use = page.getByRole('button', { name: 'Use and upload this file' });
    await use.click();
    await step(page, 'Our terms of use have changed');
    await page.getByRole('button', { name: 'Back' }).click();
    await step(page, 'Upload your video');
    // Not agreed: the recording stays at its review, with the reason and Try again.
    await expect(review).toBeVisible();
    await page.getByRole('button', { name: 'Try again' }).click();
    await step(page, 'Our terms of use have changed');
    await page
      .locator('label')
      .filter({ hasText: /I agree to version 2 of the terms of use/ })
      .click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    // The upload started: the review is gone and the upload's own status shows.
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    await expect(review).toBeHidden();
    await expect(use).toBeHidden();
    await expect(
      page.getByRole('button', { name: 'Record now' }),
    ).toBeVisible();
    const { requests, videos } = await me.uploads();
    // Two refused requests (Use and upload this file, Try again), then the one after agreeing: one video.
    expect(requests).toBe(3);
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ done: true });
    expect(videos[0].received).toBe(videos[0].length);
  });

  test('from “Record now” until the recording has uploaded, Continue is greyed out (REQ-SHR-161)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    // A file first, so the step is complete and Continue can go on.
    const path = info.outputPath('chosen.mp4');
    writeFileSync(path, Buffer.alloc(64 * 1024, 7));
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: /)).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeEnabled();

    // Record now: the recorder is open, before and while recording, and at the review.
    await page.getByRole('button', { name: 'Record now' }).click();
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeEnabled();
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(timer(page)).toContainText('0:01');
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    await expect(next).toBeDisabled();
    // Enter in the title doesn't go on either.
    await page.getByLabel('Title').press('Enter');
    await expect(recorderScreen(page, 'review')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Add some details' }),
    ).toHaveCount(0);

    // Use and upload this file, with the upload held part way: still greyed out.
    await me.tus({ hold: true });
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(recorderScreen(page, 'review')).toBeHidden();
    await expect(page.locator('[data-upload-phase]')).toHaveAttribute(
      'data-upload-phase',
      'uploading',
    );
    await expect(next).toBeDisabled();
    // Once it has uploaded, Continue goes on with no question.
    await me.tus({ hold: false });
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    await expect(next).toBeEnabled();
    await next.click();
    await step(page, 'Add some details');
    await expect(
      page.getByRole('dialog', { name: 'Leave without your recording?' }),
    ).toHaveCount(0);
  });

  test('a recording whose resume is refused stays held: Continue greyed out, leaving asks, and Try again sends the recording (REQ-SHR-161, REQ-SHR-152)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    await me.tus({ hold: true });
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    const phase = page.locator('[data-upload-phase]');
    await expect(phase).toHaveAttribute('data-upload-phase', 'uploading');
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(phase).toHaveAttribute('data-upload-phase', 'paused');

    // Resume can't save the story, so the upload can't carry on yet.
    await titleNotSaved(page);
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(notSent(page)).toBeVisible();
    await expect(phase).toHaveAttribute('data-upload-phase', 'idle');
    // The recording is still only on this device: held, with its own Try again.
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeDisabled();
    await expect(
      page.getByText(
        'Your recording hasn’t finished uploading, and it’s only on this device until it has.',
      ),
    ).toBeVisible();
    await expect(page.getByText(/Choose the same file again/)).toHaveCount(0);
    const dialog = page.getByRole('dialog', {
      name: 'Leave without your recording?',
    });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    await expect(dialog).toBeHidden();
    await expect(next).toBeDisabled();

    // Try again before the story can be saved is refused the same way, and stays held.
    const again = page.getByRole('button', { name: 'Try again', exact: true });
    // Marked, so the message seen next is this try's own and not the one Resume left.
    await notSent(page).evaluate((el) => el.setAttribute('data-earlier', ''));
    await again.click();
    await expect(page.locator('[data-earlier]')).toHaveCount(0);
    await expect(notSent(page)).toBeVisible();
    await expect(next).toBeDisabled();

    // With no title, Try again says it needs one, and the recording is still held.
    await page.getByLabel('Title').fill('');
    await again.click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Give your story a title' }),
    ).toBeVisible();
    await expect(next).toBeDisabled();

    // Once it can be saved, Try again carries the same recording on to the end.
    await page.unroute(STORY);
    await page.getByLabel('Title').fill('Recorded in the page');
    await me.tus({ hold: false });
    await again.click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    await expect(next).toBeEnabled();
    const { videos } = await me.uploads();
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ done: true });
    expect(videos[0].received).toBe(videos[0].length);
    await next.click();
    await step(page, 'Add some details');
    await expect(dialog).toHaveCount(0);
  });

  test('cancelling a held recording’s upload lets it go: Continue and leaving are free again (REQ-SHR-161, REQ-SHR-152)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await me.tus({ hold: true });
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await page.getByRole('button', { name: 'Pause' }).click();
    await titleNotSaved(page);
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(
      page.getByRole('button', { name: 'Try again', exact: true }),
    ).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(page.getByText(/^Upload cancelled/)).toBeVisible();
    await expect(next).toBeEnabled();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Leave without your recording?' }),
    ).toHaveCount(0);
  });

  test('a recording that has uploaded isn’t held again when a replacement file is refused: Continue stays on, leaving doesn’t ask, and it isn’t sent again (REQ-SHR-161, REQ-SHR-152)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeEnabled();

    // The story can't be saved: another file can't be sent, so the panel is left idle.
    await titleNotSaved(page);
    const path = info.outputPath('chosen.mp4');
    writeFileSync(path, Buffer.alloc(64 * 1024, 7));
    await page.getByLabel('Choose another file').setInputFiles(path);
    await expect(notSent(page)).toBeVisible();
    await expect(page.locator('[data-upload-phase]')).toHaveAttribute(
      'data-upload-phase',
      'idle',
    );
    // The recording has uploaded: nothing is held.
    await expect(next).toBeEnabled();
    await expect(page.getByText(/hasn’t finished uploading/)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Try again', exact: true }),
    ).toHaveCount(0);
    await page.unroute(STORY);
    await page.getByLabel('Title').fill('Recorded in the page');
    const { requests, videos } = await me.uploads();
    expect(requests).toBe(1);
    expect(videos).toMatchObject([{ done: true }]);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await expect(
      page.getByRole('dialog', { name: 'Leave without your recording?' }),
    ).toHaveCount(0);
  });

  test('a recording whose link has run out is refused on resuming for newer terms: not agreeing keeps it held with one Try again, and agreeing then finishes the same video (REQ-SHR-161, REQ-CON-025)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    // The link runs out within the minutes a resume renews it in.
    await page.route(/\/v1\/stories\/[^/]+\/upload-url$/, async (route) => {
      const res = await route.fetch();
      if (!res.ok()) return route.fulfill({ response: res });
      const json = await res.json();
      json.expiresAt = new Date(Date.now() + 60_000).toISOString();
      return route.fulfill({ response: res, json });
    });
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await me.tus({ hold: true });
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    const phase = page.locator('[data-upload-phase]');
    await expect(phase).toHaveAttribute('data-upload-phase', 'uploading');
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(phase).toHaveAttribute('data-upload-phase', 'paused');

    // Newer terms: the resume's fresh link is refused until they're agreed.
    await me.agreements({ terms: 1 });
    await page.getByRole('button', { name: 'Resume' }).click();
    await step(page, 'Our terms of use have changed');
    await page.getByRole('button', { name: 'Back' }).click();
    await step(page, 'Upload your video');
    await expect(phase).toHaveAttribute('data-upload-phase', 'idle');
    await expect(
      page.getByRole('alert').filter({ hasText: 'terms of use' }),
    ).toBeVisible();
    await expect(
      page.getByText(
        'Your recording hasn’t finished uploading, and it’s only on this device until it has.',
      ),
    ).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeDisabled();
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    await expect(tryAgain).toHaveCount(1);

    await me.tus({ hold: false });
    await tryAgain.click();
    await step(page, 'Our terms of use have changed');
    await page
      .locator('label')
      .filter({ hasText: /I agree to version 2 of the terms of use/ })
      .click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    await expect(next).toBeEnabled();
    const { videos } = await me.uploads();
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ done: true });
    expect(videos[0].received).toBe(videos[0].length);
  });

  /** A recording held after its resume was refused (no save), then another file refused too. */
  async function heldThenReplacementRefused(
    page: Page,
    me: Awaited<ReturnType<typeof person>>,
    path: string,
  ) {
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await me.tus({ hold: true });
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await page.getByRole('button', { name: 'Pause' }).click();
    await titleNotSaved(page);
    await page.getByRole('button', { name: 'Resume' }).click();
    const held = page.getByText(
      'Your recording hasn’t finished uploading, and it’s only on this device until it has.',
    );
    await expect(held).toBeVisible();
    // Another file, with the story still not saved: refused before anything is sent.
    writeFileSync(path, Buffer.alloc(64 * 1024, 7));
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(notSent(page)).toBeVisible();
    await expect(page.locator('[data-upload-phase]')).toHaveAttribute(
      'data-upload-phase',
      'idle',
    );
    // The recording is still the story's, and still held.
    await expect(held).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeDisabled();
    const dialog = page.getByRole('dialog', {
      name: 'Leave without your recording?',
    });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    await expect(dialog).toBeHidden();
    return next;
  }

  test('a refused replacement file leaves a held recording held, and Try again then finishes the recording (REQ-SHR-161, REQ-SHR-152)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    const next = await heldThenReplacementRefused(
      page,
      me,
      info.outputPath('chosen.mp4'),
    );
    await page.unroute(STORY);
    await page.getByLabel('Title').fill('Recorded in the page');
    await me.tus({ hold: false });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    await expect(next).toBeEnabled();
    const { requests, videos } = await me.uploads();
    expect(requests).toBe(1);
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ done: true });
    expect(videos[0].received).toBe(videos[0].length);
  });

  test('a refused replacement file leaves a held recording held, and Cancel upload then lets it go (REQ-SHR-161, REQ-SHR-152)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    const next = await heldThenReplacementRefused(
      page,
      me,
      info.outputPath('chosen.mp4'),
    );
    await page.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(page.getByText(/^Upload cancelled/)).toBeVisible();
    await expect(next).toBeEnabled();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Leave without your recording?' }),
    ).toHaveCount(0);
  });

  test('closing the recorder with nothing recorded gives Continue back (REQ-SHR-161)', async ({
    page,
    request,
  }, info) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    const path = info.outputPath('chosen.mp4');
    writeFileSync(path, Buffer.alloc(64 * 1024, 7));
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: /)).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await page.getByRole('button', { name: 'Record now' }).click();
    await expect(next).toBeDisabled();
    await recorderScreen(page, 'intro')
      .getByRole('button', { name: 'Back' })
      .click();
    await expect(next).toBeEnabled();
  });

  test('after “Record now”, a reload before “Use and upload this file” leaves the earlier uploaded file on the story (REQ-SHR-163)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await imitate(page);
    await toUpload(page);
    const path = info.outputPath('chosen.mp4');
    writeFileSync(path, Buffer.alloc(64 * 1024, 7));
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: chosen\.mp4/)).toBeVisible();
    const before = await me.uploads();
    expect(before.requests).toBe(1);
    expect(before.videos).toEqual([
      expect.objectContaining({ done: true, deleted: false }),
    ]);

    // Record now, a take at the review: nothing asked for, nothing removed.
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    expect(await me.uploads()).toMatchObject({
      requests: 1,
      videos: [{ id: before.videos[0].id, done: true, deleted: false }],
    });

    // The page reloads (the browser's question answered Leave): the take is gone, the file stays.
    page.on('dialog', (d) => void d.accept());
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(page.getByText(/^Uploaded: chosen\.mp4/)).toBeVisible();
    expect(await me.uploads()).toMatchObject({
      requests: 1,
      videos: [{ id: before.videos[0].id, done: true, deleted: false }],
    });
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(next).toBeEnabled();
    await next.click();
    await step(page, 'Add some details');
  });

  test('Leave on a way out that goes nowhere (the step already showing) keeps the recording and the question (REQ-SHR-152)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await startRecording(page);
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    const dialog = page.getByRole('dialog', {
      name: 'Leave without your recording?',
    });
    await page
      .getByRole('navigation', { name: 'Steps' })
      .locator('[aria-current="step"]')
      .click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Leave' }).click();
    await expect(dialog).toBeHidden();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    // Still asked: Back, and closing the page.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Stay' }).last().click();
    const asked = new Promise<string>((resolve) =>
      page.once('dialog', (d) => {
        resolve(d.type());
        void d.dismiss();
      }),
    );
    await page.close({ runBeforeUnload: true });
    expect(await asked).toBe('beforeunload');
    expect(page.isClosed()).toBe(false);
  });
});

test.describe('the phone’s full-screen recorder', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      info.project.name !== 'phone-320',
      'the recorder fills the screen on phones only; the smallest one',
    );
  });

  /** What the frame covers: the share step's Back and Save Draft and Exit, a header link, the hearts offer. */
  const covered = (page: Page) => [
    page
      .getByRole('button', { name: 'Back', exact: true })
      .and(page.locator(':not([data-camera-frame] *)')),
    page.getByRole('button', { name: 'Save Draft and Exit' }),
    page.getByRole('link', { name: 'Browse stories' }).first(),
    page.locator('[data-device-hearts-prompt]').getByRole('button', {
      name: 'Add',
      exact: true,
    }),
  ];

  /** Whether the element is outside the reach of keyboard and screen readers (inside an inert part). */
  const isInert = (control: Locator) =>
    control.evaluate((el) => el.closest('[inert]') !== null);

  /**
   * Tab and Shift+Tab from the frame's controls never reach the page it covers, which is inert;
   * the offline line and restart notice over it stay readable.
   */
  async function expectFocusKeptIn(page: Page, at: string) {
    const f = frame(page);
    await expect(f, at).toBeVisible();
    for (const control of covered(page))
      expect(await isInert(control), `${at}: covered content is inert`).toBe(
        true,
      );
    expect(
      await isInert(page.locator('[data-over-camera-frame]')),
      `${at}: the notices over the frame stay readable`,
    ).toBe(false);
    for (const key of ['Tab', 'Shift+Tab']) {
      await f.getByRole('button').first().focus();
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press(key);
        // In the frame, or out of the page to the browser's own controls (no element has focus).
        const inside = await f.evaluate(
          (el) =>
            el.contains(document.activeElement) ||
            document.activeElement === document.body,
        );
        expect(inside, `${at}: focus after ${key} ×${i + 1}`).toBe(true);
      }
    }
  }

  /** The control takes a press: it is the element at its centre and a trial click passes. */
  async function expectTakesPresses(control: Locator) {
    await expect(control).toBeInViewport({ ratio: 1 });
    const hit = await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(
        r.left + r.width / 2,
        r.top + r.height / 2,
      );
      return at !== null && el.contains(at);
    });
    expect(hit, 'the element at its centre is the control').toBe(true);
    await control.click({ trial: true, timeout: 2_000 });
  }

  test('while it is open, keyboard and screen-reader focus stays in it: ready, recording and paused; the review after Stop is in the page again (REQ-LOOK-051, REQ-SHR-148, REQ-FAV-005)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await heartOnThisDevice(page);
    await imitate(page);
    await toUpload(page);
    const offer = page.locator('[data-device-hearts-prompt]');
    await expect(offer).toBeVisible();
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeFocused();
    await expectFocusKeptIn(page, 'ready');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(timer(page)).toContainText('0:01');
    await expectFocusKeptIn(page, 'recording');
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeFocused();
    await expectFocusKeptIn(page, 'paused');
    await page.getByRole('button', { name: 'Stop' }).click();
    // The review is in the page: nothing is inert, and the hearts offer is back and takes presses.
    await expect(recorderScreen(page, 'review')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Use and upload this file' }),
    ).toBeFocused();
    expect(await page.locator('[inert]').count()).toBe(0);
    await expectTakesPresses(
      offer.getByRole('button', { name: 'Add', exact: true }),
    );
    await page
      .getByRole('button', { name: 'Use and upload this file' })
      .click();
    await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
    expect(await page.locator('[inert]').count()).toBe(0);
    await expectTakesPresses(
      offer.getByRole('button', { name: 'Add', exact: true }),
    );
  });

  test('Back puts focus on Record now, and nothing is left inert; the hearts offer takes presses again (REQ-LOOK-051, REQ-FAV-005)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await heartOnThisDevice(page);
    await imitate(page);
    await toUpload(page);
    const offer = page.locator('[data-device-hearts-prompt]');
    await expect(offer).toBeVisible();
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeEnabled();
    await expectFocusKeptIn(page, 'ready');
    await frame(page).getByRole('button', { name: 'Back' }).click();
    await expect(frame(page)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Record now' }),
    ).toBeFocused();
    expect(await page.locator('[inert]').count()).toBe(0);
    await expectTakesPresses(
      offer.getByRole('button', { name: 'Add', exact: true }),
    );
  });
  test('a popover or full screen open as it opens holds the page live; when it closes, the covered page goes out of reach (REQ-LOOK-051)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    // A popover in the top layer (manual: a click doesn't close it), and a button that puts an
    // element full screen (it needs the person's press).
    await page.evaluate(() => {
      const pop = document.createElement('div');
      pop.id = 'e2e-popover';
      pop.popover = 'manual';
      pop.textContent = 'A popover';
      document.body.append(pop);
      pop.showPopover();
      const full = document.createElement('div');
      full.id = 'e2e-full';
      document.body.append(full);
      const go = document.createElement('button');
      go.id = 'e2e-go-full';
      go.textContent = 'Full screen';
      go.onclick = () => void full.requestFullscreen();
      document.body.prepend(go);
    });
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeEnabled();
    const saveAndExit = page.getByRole('button', {
      name: 'Save Draft and Exit',
    });
    expect(await isInert(saveAndExit)).toBe(false);
    await page.evaluate(() =>
      (document.getElementById('e2e-popover') as HTMLElement).hidePopover(),
    );
    await expect.poll(() => isInert(saveAndExit)).toBe(true);
    // Full screen: the page is live while it lasts, and out of reach once it ends.
    await page.evaluate(() =>
      (document.getElementById('e2e-go-full') as HTMLElement).removeAttribute(
        'inert',
      ),
    );
    await page.locator('#e2e-go-full').dispatchEvent('click');
    await expect
      .poll(() => page.evaluate(() => document.fullscreenElement?.id))
      .toBe('e2e-full');
    await expect.poll(() => isInert(saveAndExit)).toBe(false);
    await page.evaluate(() => document.exitFullscreen());
    await expect
      .poll(() => page.evaluate(() => document.fullscreenElement))
      .toBeNull();
    await expect.poll(() => isInert(saveAndExit)).toBe(true);
  });

  test('a question that opens while it fills the screen takes focus (REQ-LOOK-051)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeFocused();
    const header = page.locator('header').first();
    await expect.poll(() => isInert(header)).toBe(true);
    // A modal dialog that opens in the covered page, as the library's Dialog opens one: showModal,
    // then focus on its first control.
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'e2e-dialog';
      dialog.setAttribute('aria-label', 'A question');
      const yes = document.createElement('button');
      yes.textContent = 'Yes';
      const no = document.createElement('button');
      no.textContent = 'No';
      dialog.append(yes, no);
      document.querySelector('header')?.append(dialog);
      dialog.showModal();
      yes.focus();
    });
    const dialog = page.locator('#e2e-dialog');
    await expect.poll(() => isInert(dialog)).toBe(false);
    await expect(dialog.getByRole('button', { name: 'Yes' })).toBeFocused();
  });

  test('a dialog opened without being modal in the covered page leaves focus on the recorder (REQ-LOOK-051)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const record = page.getByRole('button', { name: 'Record', exact: true });
    await expect(record).toBeFocused();
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'e2e-dialog';
      const yes = document.createElement('button');
      yes.textContent = 'Yes';
      dialog.append(yes);
      document.querySelector('header')?.append(dialog);
      // Open, not modal: no showModal, and not show(), whose own focusing moves focus itself.
      dialog.setAttribute('open', '');
    });
    await expect(page.locator('#e2e-dialog')).toBeVisible();
    // Give the page's checks their turn, then focus is still where the person left it.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    await expect(record).toBeFocused();
  });

  test('the restart notice over it stays in reach: Tab gets to its Copy, which takes presses and copies (REQ-LOOK-051, REQ-ERR-010)', async ({
    context,
    page,
    request,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'Firefox has no clipboard permission to grant',
    );
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    // The next save answers "restarting": the notice shows, with its reference and Copy.
    let restarting = true;
    await page.route(`${STUB_USER_URL}/**`, async (route) => {
      const method = route.request().method();
      if (!restarting || method === 'GET' || method === 'OPTIONS')
        return route.fallback();
      restarting = false;
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        headers: {
          'access-control-allow-origin': new URL(page.url()).origin,
          'retry-after': '61',
        },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Service restarting',
          status: 503,
          code: 'service_restarting',
          restartingSince: '2026-11-07T12:00:00.000Z',
          retryAfterSeconds: 61,
        }),
      });
    });
    await page.getByLabel('Title').fill('Recorded in the page, again');
    const notice = page.locator('[data-restarting-notice]');
    await expect(notice).toContainText('Our compute is currently restarting');
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeFocused();
    const copy = notice.getByRole('button', { name: 'Copy the reference' });
    expect(await isInert(copy)).toBe(false);
    // Tab from the frame's last control reaches it.
    await frame(page).getByRole('button').last().focus();
    let reached = false;
    for (let i = 0; i < 4 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await copy.evaluate((el) => el === document.activeElement);
    }
    expect(reached, 'Tab reaches Copy').toBe(true);
    await expectTakesPresses(copy);
    await copy.click();
    await expect(copy).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      await notice.locator('[data-reference-value]').innerText(),
    );
  });
});

test('a leave question open as the screen narrows to a phone’s stays usable; after Stay, the covered page is out of reach and focus is in the recorder (REQ-LOOK-051, REQ-SHR-152)', async ({
  page,
  request,
}, info) => {
  test.skip(
    info.project.name !== 'desktop-1280',
    'recording at a computer’s width, then narrowing to a phone’s',
  );
  await person(page, request);
  await imitate(page);
  await toUpload(page);
  await startRecording(page);
  const dialog = page.getByRole('dialog', {
    name: 'Leave without your recording?',
  });
  await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  // The frame now fills the screen.
  await expect
    .poll(async () => (await frame(page).boundingBox())?.width)
    .toBe(320);
  // The question is still a working modal: open, not inert, and focus stays in it.
  await expect(dialog).toBeVisible();
  expect(
    await dialog.evaluate(
      (el) => (el as HTMLDialogElement).open && el.closest('[inert]') === null,
    ),
  ).toBe(true);
  const stay = dialog.getByRole('button', { name: 'Stay' }).last();
  await stay.focus();
  await expect(stay).toBeFocused();
  // Tab goes round the question's controls (or out to the browser's own, nothing focused),
  // never to the page or the recorder, and comes back to Stay.
  await dialog.getByRole('button').first().focus();
  let backToStay = false;
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(
      await dialog.evaluate(
        (el) =>
          el.contains(document.activeElement) ||
          document.activeElement === document.body,
      ),
      `Tab ×${i + 1} stays in the question`,
    ).toBe(true);
    backToStay ||= await stay.evaluate((el) => el === document.activeElement);
  }
  expect(backToStay, 'Tab reaches Stay').toBe(true);
  await stay.click();
  await expect(dialog).toBeHidden();
  // Back at the recorder: the page it covers is inert, and focus is in the recorder.
  await expect
    .poll(() =>
      page
        .getByRole('button', { name: 'Save Draft and Exit' })
        .evaluate((el) => el.closest('[inert]') !== null),
    )
    .toBe(true);
  await expect
    .poll(() =>
      frame(page).evaluate((el) => el.contains(document.activeElement)),
    )
    .toBe(true);
});
