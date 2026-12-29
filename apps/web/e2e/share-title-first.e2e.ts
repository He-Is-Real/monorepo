import { join } from 'node:path';
import { expect, type Locator, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  FAKE_MEDIA,
  imitate,
  person,
  recorderScreen,
  startRecording,
  step,
  toUpload,
} from './recorder';

// The upload step of a video or audio story waits for the story's title: what is greyed out, when
// it becomes usable, and what a title cleared later leaves alone. Each test is its own person.

test.use(FAKE_MEDIA);

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
});

const LINE = 'Give your story a title first.';

const title = (page: Page) => page.getByLabel('Title');
const line = (page: Page) => page.getByText(LINE, { exact: true });
const phase = (page: Page) => page.locator('[data-upload-phase]');
const next = (page: Page) =>
  page.getByRole('button', { name: 'Continue', exact: true });
const recordNow = (page: Page) =>
  page.getByRole('button', { name: 'Record now' });

/** A picture drawn in the page, as the browser encodes it. */
async function drawn(page: Page) {
  const bytes = await page.evaluate(async () => {
    const c = new OffscreenCanvas(900, 900);
    const ctx = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
    ctx.fillStyle = '#4e9ba0';
    ctx.fillRect(0, 0, 900, 900);
    const blob = await c.convertToBlob({ type: 'image/png' });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return {
    name: 'picture.png',
    mimeType: 'image/png',
    buffer: Buffer.from(bytes),
  };
}

/** Drags a file over the box and drops it: whether the page kept each event from the browser. */
const drop = (box: Locator, name: string, type: string) =>
  box.evaluate(
    (el, [name, type]) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(1024)], name, { type }));
      return ['dragover', 'drop'].map(
        (event) =>
          !el.dispatchEvent(
            new DragEvent(event, {
              bubbles: true,
              cancelable: true,
              dataTransfer,
            }),
          ),
      );
    },
    [name, type],
  );

const FORMATS = [
  {
    format: 'Video',
    file: { name: 'clip.mp4', mimeType: 'video/mp4' },
  },
  {
    format: 'Audio',
    file: { name: 'spoken.mp3', mimeType: 'audio/mpeg' },
  },
] as const;

for (const { format, file } of FORMATS) {
  test(`${format}: with no title, or only spaces, the upload step is greyed out and says why; typing one makes it usable at once (REQ-SHR-179)`, async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    // No save is answered: what the person types is enough by itself.
    await page.route(/\/v1\/stories$/, (route) =>
      route.request().method() === 'POST' ? undefined : route.fallback(),
    );
    await toUpload(page, format, '');
    const waiting = [
      recordNow(page),
      page.getByLabel('Choose a file'),
      ...(format === 'Audio' ? [page.getByLabel('Choose a picture')] : []),
      next(page),
    ];
    for (const typed of ['', '   ']) {
      await title(page).fill(typed);
      await expect(line(page)).toBeVisible();
      for (const control of waiting) {
        await expect(control).toBeDisabled();
        await expect(control).toHaveAccessibleDescription(new RegExp(LINE));
      }
      // Nothing is wrong yet.
      await expect(title(page)).not.toHaveAttribute('aria-invalid', 'true');

      const box = page.locator('[data-upload-phase] [data-drop-zone]');
      expect(await drop(box, file.name, file.mimeType)).toEqual([true, true]);
      await expect(box).not.toHaveClass(/border-brand/);
      if (format === 'Audio') {
        const picture = page.locator('[data-picture-phase] [data-drop-zone]');
        expect(await drop(picture, 'picture.png', 'image/png')).toEqual([
          true,
          true,
        ]);
        await expect(page.locator('[data-picture-phase]')).toHaveAttribute(
          'data-picture-phase',
          'idle',
        );
      }
      await expect(phase(page)).toHaveAttribute('data-upload-phase', 'idle');
      await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
    }
    // Back and "Save Draft and Exit" don't wait.
    await expect(
      page.getByRole('button', { name: 'Back', exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByRole('button', { name: 'Save Draft and Exit' }),
    ).toBeEnabled();

    await title(page).fill('T');
    await expect(line(page)).toHaveCount(0);
    for (const control of waiting) {
      await expect(control).toBeEnabled();
      await expect(control).not.toHaveAccessibleDescription(new RegExp(LINE));
    }
    expect((await me.uploads()).videos).toHaveLength(0);
  });

  test(`${format}: a title cleared while the file uploads stops and loses nothing (REQ-SHR-179, REQ-SHR-049)`, async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await toUpload(page, format);
    await me.tus({ hold: true });
    await page
      .getByLabel('Choose a file')
      .setInputFiles({ ...file, buffer: Buffer.alloc(256 * 1024, 7) });
    await expect(phase(page)).toHaveAttribute('data-upload-phase', 'uploading');

    // Paused, then the title goes: Resume says what it needs, and the file stays paused.
    await page.getByRole('button', { name: 'Pause' }).click();
    await title(page).fill('');
    await expect(line(page)).toBeVisible();
    await expect(next(page)).toBeDisabled();
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Give your story a title' }),
    ).toBeVisible();
    await expect(phase(page)).toHaveAttribute('data-upload-phase', 'paused');

    // With a title it carries on; cleared again meanwhile, the upload still finishes.
    await title(page).fill('Kept');
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(phase(page)).toHaveAttribute('data-upload-phase', 'uploading');
    await title(page).fill('');
    await me.tus({ hold: false });
    await expect(page.getByText(`Uploaded: ${file.name}`)).toBeVisible();
    await expect(page.getByLabel('Choose another file')).toBeDisabled();
    await expect(next(page)).toBeDisabled();

    await title(page).fill('Kept after all');
    await next(page).click();
    await step(page, 'Add some details');
    const { requests, videos } = await me.uploads();
    expect(requests).toBe(1);
    expect(videos).toMatchObject([{ done: true }]);
  });
}

test('a phone’s keyboard still composing the first word makes the upload step usable (REQ-SHR-179)', async ({
  page,
  request,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'composition is driven through CDP');
  await person(page, request);
  await toUpload(page, 'Video', '');
  await title(page).focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', {
    text: 'Fai',
    selectionStart: 3,
    selectionEnd: 3,
  });
  await expect(title(page)).toHaveValue('Fai');
  await expect(recordNow(page)).toBeEnabled();
  await recordNow(page).click();
  await expect(recorderScreen(page, 'intro')).toBeVisible();
});

test('by keyboard: the title says what waits, Tab passes what is greyed out, and reaches it once there is a title (REQ-SHR-179)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await toUpload(page, 'Video', '');
  // Tab skips greyed-out buttons, so the title itself says it too, and not on every key.
  await expect(title(page)).toHaveAccessibleDescription(new RegExp(LINE));
  await expect(
    page.locator('[aria-live], [role="status"], [role="alert"]').filter({
      hasText: LINE,
    }),
  ).toHaveCount(0);
  await title(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('button', { name: 'Back', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(title(page)).toBeFocused();
  await page.keyboard.type('Found');
  await expect(title(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(recordNow(page)).toBeFocused();
});

test('the title cleared while the recorder is open: it stays open, its files wait, and closing it moves focus to the title (REQ-SHR-179)', async ({
  page,
  request,
}) => {
  await person(page, request);
  // This browser can't record: the recorder's screen offers files instead.
  await imitate(page, { noRecorder: true });
  await toUpload(page);
  await recordNow(page).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked.getByLabel('Choose a file')).toBeEnabled();
  await title(page).fill('');
  await expect(blocked).toBeVisible();
  await expect(blocked.getByLabel('Choose a file')).toBeDisabled();
  await expect(blocked.getByLabel('Choose a file')).toHaveAccessibleDescription(
    LINE,
  );
  await blocked.getByRole('button', { name: 'Back' }).press('Enter');
  await expect(recordNow(page)).toBeDisabled();
  await expect(title(page)).toBeFocused();
});

test('the title cleared while recording: the take goes on, and is sent once there is a title (REQ-SHR-179, REQ-SHR-145)', async ({
  page,
  request,
}, info) => {
  test.skip(
    info.project.name.startsWith('phone'),
    'a phone’s recorder fills the screen, over the title',
  );
  const me = await person(page, request);
  await imitate(page);
  await toUpload(page);
  await startRecording(page);
  await title(page).fill('');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeEnabled();
  await page.getByRole('button', { name: 'Stop' }).click();
  const use = page.getByRole('button', { name: 'Use and upload this file' });
  await use.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Give your story a title' }),
  ).toBeVisible();
  await expect(recorderScreen(page, 'review')).toBeVisible();
  await title(page).fill('Recorded in the page');
  await use.click();
  await expect(page.getByText(/^Uploaded: Recording/)).toBeVisible();
  expect((await me.uploads()).videos).toMatchObject([{ done: true }]);
});

test('the title cleared with an audio story’s picture on it: the picture stays and can be removed, another waits (REQ-SHR-179)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await toUpload(page, 'Audio');
  await page.getByLabel('Choose a picture').setInputFiles(await drawn(page));
  await expect(
    page.getByText('Picture added. You can continue.'),
  ).toBeVisible();
  await title(page).fill('');
  await expect(page.getByLabel('Choose another picture')).toBeDisabled();
  await expect(page.locator('[data-picture-preview] img')).toBeVisible();
  await page.getByRole('button', { name: 'Remove picture' }).click();
  await expect(page.locator('[data-picture-preview]')).toHaveCount(0);
});

test('the title cleared while a thumbnail is being cropped: the crop stays, and is used once there is a title (REQ-SHR-179)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await toUpload(page);
  await page
    .getByLabel('Choose a file')
    .setInputFiles(join(__dirname, 'fixtures', 'landscape.webm'));
  await expect(page.getByText(/^Uploaded: landscape\.webm/)).toBeVisible();
  await page.getByLabel('Choose a thumbnail').setInputFiles(await drawn(page));
  const use = page.getByRole('button', { name: 'Use this thumbnail' });
  await expect(use).toBeEnabled();
  await title(page).fill('');
  await expect(use).toBeDisabled();
  await expect(use).toHaveAccessibleDescription(LINE);
  await expect(page.locator('[data-cropper]')).toBeVisible();
  await title(page).fill('Kept');
  await use.click();
  await expect(
    page.getByText('Thumbnail added. You can continue.'),
  ).toBeVisible();
});
