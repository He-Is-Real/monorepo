import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  cutCamera,
  FAKE_MEDIA,
  hideAndShow,
  imitate,
  person,
  recorderScreen,
  startRecording,
  step,
  timer,
  toUpload,
} from './recorder';

// iPhone-style failures of the share page's recorder (BR15), imitated on Chromium: no Safari or
// WebKit runs anywhere (PRIN-10, REQ-DIR-024). Each test makes Chromium fail the way an iPhone is
// known to (the camera cut by a lock or an app switch, the page hidden, permission refused after a
// reload, the recorder failing, memory running out, only MP4 recordable, no recorder at all) and
// checks the page's answer: what was recorded is kept, or the person is led to the camera app and
// "Choose a file". It proves our reaction, not that a real iPhone behaves so: that is the manual
// list's iPhone half (docs/runbooks/manual-release-tests.md). The code under test there is
// apps/web/src/components/share/recorder/iphone (IPHONE-FROZEN).

test.use(FAKE_MEDIA);

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  // An iPhone's recorder is imitated on Chromium, which records MP4 as Safari does; Firefox can't.
  test.skip(
    process.env['E2E_BROWSER'] === 'firefox',
    'imitates Safari on Chromium',
  );
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
});

/** Safari's and the iPhone browsers' recorder: MP4 only. */
const MP4_ONLY = ['video/mp4', 'audio/mp4'];

const uploaded = (page: Page) =>
  expect(page.getByText(/^Uploaded: /)).toBeVisible();

/**
 * A phone or tablet project (Chrome on Android, by `imitate`'s user agent): only there is the
 * camera app offered (REQ-SHR-155).
 */
const phone = (project: string) => project !== 'desktop-1280';

test('an iPhone-style recorder (MP4 only) records an MP4 that uploads (REQ-SHR-147)', async ({
  page,
  request,
}) => {
  const me = await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await startRecording(page);
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Use and upload this file' }).click();
  await uploaded(page);
  expect((await me.uploads()).videos).toMatchObject([
    { contentType: 'video/mp4', done: true },
  ]);
});

test('the page hidden while recording (app switch, lock) pauses it; Resume carries on the same recording (REQ-SHR-156)', async ({
  page,
  request,
}) => {
  const me = await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await startRecording(page);
  await hideAndShow(page);
  await expect(
    page.getByText(
      'Paused while this page was hidden. Resume when you’re ready.',
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Use and upload this file' }).click();
  await uploaded(page);
  const { videos } = await me.uploads();
  expect(videos).toHaveLength(1);
  // One recorder made the one file.
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __recorders: unknown[] }).__recorders.length,
    ),
  ).toBe(1);
});

test('the camera cut for good while recording keeps what was recorded and goes to the review (REQ-SHR-157)', async ({
  page,
  request,
}) => {
  const me = await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await startRecording(page);
  await cutCamera(page);
  const review = recorderScreen(page, 'review');
  await expect(review).toContainText(
    'Your camera or microphone stopped, so the recording ended there.',
  );
  await page.getByRole('button', { name: 'Use and upload this file' }).click();
  await uploaded(page);
  expect((await me.uploads()).videos).toMatchObject([{ done: true }]);
});

test('the camera cut while paused away: Resume keeps what was recorded and goes to the review (REQ-SHR-156, REQ-SHR-157)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await startRecording(page);
  await page.getByRole('button', { name: 'Pause' }).click();
  await cutCamera(page);
  await expect(recorderScreen(page, 'review')).toContainText(
    'Your camera or microphone stopped',
  );
});

// Chromium 161 crashes when a closing page stops the microphone from inside the camera's `ended`
// event. Playwright can't see a crash that comes after a test's page closes, so this checks the order.
test('the camera cut before recording: the microphone is let go only after the camera’s “ended” event', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page);
  // The recorder starts listening just after its screen shows: the test waits for that.
  await page.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    MediaStreamTrack.prototype.addEventListener = function (
      this: MediaStreamTrack,
      ...args: Parameters<typeof add>
    ) {
      add.apply(this, args);
      if (args[0] === 'ended' && this.kind === 'video')
        (window as unknown as { __watched: boolean }).__watched = true;
    };
  });
  await toUpload(page);
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  await page.waitForFunction(
    () => (window as unknown as { __watched?: boolean }).__watched,
  );
  const microphone = () =>
    page.evaluate(() => {
      const { __streams } = window as unknown as { __streams: MediaStream[] };
      return __streams[__streams.length - 1].getAudioTracks()[0].readyState;
    });
  const duringEvent = await page.evaluate(async () => {
    const { __streams } = window as unknown as { __streams: MediaStream[] };
    const stream = __streams[__streams.length - 1];
    const [camera] = stream.getVideoTracks();
    const [microphone] = stream.getAudioTracks();
    camera.stop();
    camera.dispatchEvent(new Event('ended'));
    // Microtasks the event queued run here: they are still too soon.
    await Promise.resolve();
    return microphone.readyState;
  });
  expect(duringEvent).toBe('live');
  await expect(page.getByText('Your camera turned off.')).toBeVisible();
  await expect.poll(microphone).toBe('ended');
});

test('the camera cut before recording asks for it again (REQ-SHR-157)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  await cutCamera(page);
  await expect(page.getByText('Your camera turned off.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
});

test('the browser’s recorder failing part way keeps what was recorded (REQ-SHR-157)', async ({
  page,
  request,
}) => {
  const me = await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await startRecording(page);
  await page.evaluate(() =>
    (
      window as unknown as { __recorders: MediaRecorder[] }
    ).__recorders[0].dispatchEvent(new Event('error')),
  );
  await expect(recorderScreen(page, 'review')).toContainText(
    'Recording stopped early because of a problem in the browser.',
  );
  await page.getByRole('button', { name: 'Use and upload this file' }).click();
  await uploaded(page);
  expect((await me.uploads()).videos).toHaveLength(1);
});

test('a device out of memory for the recording leads to “Choose a file”, and on a phone the camera app (REQ-SHR-155)', async ({
  page,
  request,
}, info) => {
  const me = await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await startRecording(page);
  await page.evaluate(() => {
    (window as unknown as { __noMemory: boolean }).__noMemory = true;
  });
  await page.getByRole('button', { name: 'Stop' }).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked).toHaveAttribute('data-problem', 'memory');
  await page.evaluate(() => {
    (window as unknown as { __noMemory: boolean }).__noMemory = false;
  });
  await expect(blocked.getByText('Use your camera app instead')).toHaveCount(
    phone(info.project.name) ? 1 : 0,
  );
  // "Choose a file" still leads to an upload.
  const path = info.outputPath('clip.mp4');
  writeFileSync(path, Buffer.alloc(64 * 1024, 7));
  await blocked.getByLabel('Choose a file').setInputFiles(path);
  await uploaded(page);
  expect((await me.uploads()).videos).toHaveLength(1);
});

// Chromium's fake camera and microphone are both listed, so a "not found" refusal blames neither:
// they are there and didn't start (REQ-SHR-166). Which one is missing is in
// share-recorder-missing.e2e.ts.
for (const [name, problem, tryAgain] of [
  ['NotAllowedError', 'denied', true],
  ['SecurityError', 'denied', true],
  ['NotFoundError', 'busy', true],
  ['OverconstrainedError', 'busy', true],
  ['NotReadableError', 'busy', true],
  ['AbortError', 'busy', true],
] as const) {
  test(`getUserMedia refusing with ${name} offers “Choose a file”, and on a phone the camera app (REQ-SHR-155, REQ-SHR-166)`, async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await imitate(page, { types: MP4_ONLY });
    await page.addInitScript((n) => {
      (window as unknown as { __gumError: string }).__gumError = n;
    }, name);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked).toHaveAttribute('data-problem', problem);
    await expect(
      blocked.getByRole('button', { name: 'Try again' }),
    ).toHaveCount(tryAgain ? 1 : 0);
    const path = info.outputPath('camera-app.mp4');
    writeFileSync(path, Buffer.alloc(64 * 1024, 7));
    const app = blocked.getByLabel('Use your camera app instead');
    if (phone(info.project.name)) {
      // The camera app: a file input that opens it (`capture`), whose clip uploads as a file does.
      await expect(app).toHaveAttribute('capture', 'user');
      await expect(app).toHaveAttribute('accept', 'video/*');
      await app.setInputFiles(path);
    } else {
      // A computer's browser would open the file chooser for it: no such button there.
      await expect(app).toHaveCount(0);
      await blocked.getByLabel('Choose a file').setInputFiles(path);
    }
    await uploaded(page);
    expect((await me.uploads()).videos).toMatchObject([
      { contentType: 'video/mp4', done: true },
    ]);
  });
}

test('permission refused again after a reload shows the camera-blocked screen; allowed, Try again starts the camera (REQ-SHR-155)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page, { types: MP4_ONLY });
  await toUpload(page);
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  // An iPhone forgets the answer on reload and asks again; this time the person refuses.
  // (Chromium's fake prompt always allows, so the refusal is the page's getUserMedia's.)
  await page.reload();
  await page.evaluate(() => {
    (window as unknown as { __gumError: string }).__gumError =
      'NotAllowedError';
  });
  // The share page starts again at Choose: a second story, consent already given.
  await page
    .locator('label')
    .filter({ hasText: 'Upload a video file' })
    .click();
  await page.getByRole('button', { name: 'Share my video' }).click();
  await step(page, 'Prepare your story');
  await page.getByRole('button', { name: 'Upload my video' }).click();
  await step(page, 'Upload your video');
  await page.getByLabel('Title').fill('Recorded after a reload');
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked).toHaveAttribute('data-problem', 'denied');
  await expect(blocked).toHaveAttribute('data-site-blocked', 'false');
  await expect(blocked).toContainText('When your browser asks, choose Allow.');
  await page.evaluate(() => {
    delete (window as unknown as { __gumError?: string }).__gumError;
  });
  await blocked.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  await expect(timer(page)).toContainText('0:00');
});

test('a touch-screen computer (Windows, coarse pointer) gets no camera app button: its browser would open its files (REQ-SHR-155)', async ({
  page,
  request,
}, info) => {
  // A touch project gives the coarse pointer; the user agent makes it a Windows computer.
  test.skip(info.project.name !== 'phone-320', 'needs a touch screen');
  await person(page, request);
  await imitate(page, {
    types: MP4_ONLY,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  await toUpload(page);
  expect(
    await page.evaluate(
      () => window.matchMedia('(hover: none), (pointer: coarse)').matches,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    (window as unknown as { __gumError: string }).__gumError =
      'NotAllowedError';
  });
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked).toHaveAttribute('data-problem', 'denied');
  await expect(blocked.getByText('Choose a file')).toBeVisible();
  await expect(blocked.getByText('Use your camera app instead')).toHaveCount(0);
});

test('a browser with no recorder offers “Choose a file”, and on a phone the camera app, with no Try again (REQ-SHR-155)', async ({
  page,
  request,
}, info) => {
  await person(page, request);
  await imitate(page, { noRecorder: true });
  await toUpload(page);
  await page.getByRole('button', { name: 'Record now' }).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked).toHaveAttribute('data-problem', 'unsupported');
  await expect(blocked.getByRole('button', { name: 'Try again' })).toHaveCount(
    0,
  );
  await expect(blocked.getByText('Use your camera app instead')).toHaveCount(
    phone(info.project.name) ? 1 : 0,
  );
  await expect(blocked.getByText('Choose a file')).toBeVisible();
});

test('inside Instagram’s browser, “Record now” says to open Safari or Chrome; choosing a file works with no message; the camera app is offered (REQ-SHR-154, REQ-SHR-155)', async ({
  page,
  request,
}) => {
  const me = await person(page, request);
  await imitate(page, {
    types: MP4_ONLY,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0',
  });
  await toUpload(page);
  // A file first: as anywhere, with no message.
  const path = join(test.info().outputPath('chosen.mp4'));
  writeFileSync(path, Buffer.alloc(64 * 1024, 7));
  await page.getByLabel('Choose a file').setInputFiles(path);
  await uploaded(page);
  await expect(
    page.getByText('Open this page in Safari or Chrome'),
  ).toHaveCount(0);
  // Then Record now.
  await page.getByRole('button', { name: 'Record now' }).click();
  const inApp = recorderScreen(page, 'in-app');
  await expect(inApp).toContainText(
    'Open this page in Safari or Chrome to record',
  );
  await inApp.getByRole('button', { name: 'Copy the link' }).click();
  await expect(inApp.getByRole('status')).toContainText(
    /Link copied\.|Copy this link/,
  );
  // The camera app instead (BR13): it works inside these apps (an iPhone's, by its user agent).
  const app = inApp.getByLabel('Use your camera app instead');
  await expect(app).toHaveAttribute('capture', 'user');
  await expect(inApp.getByLabel('Choose a file')).toHaveCount(1);
  // The camera was never asked for.
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __constraints: unknown[] }).__constraints
          .length,
    ),
  ).toBe(0);
  expect((await me.uploads()).videos).toHaveLength(1);
});
