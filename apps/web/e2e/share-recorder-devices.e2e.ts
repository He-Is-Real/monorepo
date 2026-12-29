import { expect, test } from './policy-watch';
import {
  clearCalls,
  frame,
  imitate,
  inClick,
  order,
  person,
  recorderScreen,
  timer,
  toUpload,
} from './recorder';

// The Camera and Microphone lists on a computer (BR18, mockup 12), on Chromium's fake devices:
// two cameras (`device-count=2`) and Chromium's fake microphones. A phone or tablet has Flip
// instead (share-recorder.e2e.ts). Chromium only (PRIN-10): no Safari or WebKit.

test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream=device-count=2',
      '--use-fake-ui-for-media-stream',
    ],
  },
});

/** The device id of the live preview's camera and microphone. */
const inPreview = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const streams = (window as unknown as { __streams: MediaStream[] })
      .__streams;
    const s = streams[streams.length - 1];
    return {
      camera: s.getVideoTracks()[0]?.getSettings().deviceId,
      microphone: s.getAudioTracks()[0]?.getSettings().deviceId,
      live: s.getTracks().every((t) => t.readyState === 'live'),
    };
  });

/** What the last getUserMedia asked for, as a camera's and a microphone's device id. */
const lastAsked = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const all = (
      window as unknown as { __constraints: MediaStreamConstraints[] }
    ).__constraints;
    const c = all[all.length - 1];
    const id = (x: unknown) =>
      typeof x === 'object' && x && 'deviceId' in x
        ? (x as { deviceId: { exact: string } }).deviceId.exact
        : null;
    return { camera: id(c.video), microphone: id(c.audio) };
  });

/** Picks an entry from one of the lists (the site's Select: a themed list on a computer). */
async function pick(
  page: import('@playwright/test').Page,
  list: 'Camera' | 'Microphone',
  index: number,
) {
  const lists = recorderScreen(page, 'devices');
  await lists.getByRole('combobox', { name: list }).click();
  const option = page.getByRole('option').nth(index);
  const name = (await option.textContent())?.trim() ?? '';
  await option.click();
  await expect(lists.getByRole('combobox', { name: list })).toMatchAriaSnapshot(
    `- combobox "${list}": ${name}`,
  );
  return name;
}

test.describe('behaviour', () => {
  test.beforeEach(({ browserName }, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'a computer');
    test.skip(
      browserName !== 'chromium',
      'two cameras and microphones: Firefox has one fake device of each',
    );
  });

  test('on a computer the Camera and Microphone lists switch the preview before recording, calling getUserMedia first from the pick, hide while recording and are kept for the visit (REQ-SHR-158, REQ-SHR-159, REQ-SHR-160, REQ-SHR-165)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    // No lists before the camera is allowed: the browser gives no names until then.
    await expect(recorderScreen(page, 'devices')).toHaveCount(0);
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const lists = recorderScreen(page, 'devices');
    await expect(lists.getByRole('combobox')).toHaveCount(2);
    // No Flip on a computer: the Camera list does its work.
    await expect(page.getByRole('button', { name: 'Flip camera' })).toHaveCount(
      0,
    );
    const first = await inPreview(page);

    // The second camera: the preview turns over to it. getUserMedia is called first, while the
    // pick's click is live (REQ-SHR-165).
    await clearCalls(page);
    await pick(page, 'Camera', 1);
    await expect
      .poll(async () => (await inPreview(page)).camera)
      .not.toBe(first.camera);
    const camera = (await inPreview(page)).camera;
    expect((await lastAsked(page)).camera).toBe(camera);
    expect(await inClick(page)).toEqual([true]);
    expect((await order(page))[0]).toBe('gum');
    expect((await inPreview(page)).live).toBe(true);

    // Another microphone: the camera stays the one picked.
    await lists.getByRole('combobox', { name: 'Microphone' }).click();
    const mics = await page.getByRole('option').count();
    await page.keyboard.press('Escape');
    expect(mics).toBeGreaterThan(1);
    await clearCalls(page);
    await pick(page, 'Microphone', mics - 1);
    await expect
      .poll(async () => (await inPreview(page)).microphone)
      .not.toBe(first.microphone);
    expect(await inClick(page)).toEqual([true]);
    expect((await order(page))[0]).toBe('gum');
    expect((await inPreview(page)).camera).toBe(camera);
    const using = await inPreview(page);

    // While recording the lists go (only the camera, the timer and the buttons).
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(timer(page)).toContainText('0:01');
    await expect(lists).toHaveCount(0);
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(recorderScreen(page, 'review')).toBeVisible();
    await expect(lists).toHaveCount(0);

    // Record again, and the recorder closed and opened again: the same camera and microphone.
    await page.getByRole('button', { name: 'Record again' }).click();
    await expect(lists).toBeVisible();
    expect(await lastAsked(page)).toEqual({
      camera: using.camera,
      microphone: using.microphone,
    });
    await frame(page).getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(lists).toBeVisible();
    expect((await inPreview(page)).camera).toBe(using.camera);

    // A new visit (the page loaded again) starts with the browser's own camera: nothing was
    // stored.
    await page.reload();
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    await expect(lists).toBeVisible();
    expect(await lastAsked(page)).toEqual({ camera: null, microphone: null });
  });

  test('a picked camera still plugged in that doesn’t start says so and stays picked, with no switch to the browser’s own (REQ-SHR-160)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page);
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const lists = recorderScreen(page, 'devices');
    await expect(lists).toBeVisible();
    await pick(page, 'Camera', 1);
    await expect
      .poll(async () => (await lastAsked(page)).camera)
      .not.toBeNull();
    const camera = (await lastAsked(page)).camera;

    // The recorder closed and opened again while another app holds that camera: it's still
    // listed, so it hasn't gone.
    await frame(page).getByRole('button', { name: 'Back' }).click();
    await page.evaluate(() => {
      (window as unknown as { __gumError?: string }).__gumError =
        'NotReadableError';
    });
    await page.getByRole('button', { name: 'Record now' }).click();
    await clearCalls(page);
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked).toHaveAttribute('data-problem', 'busy');
    // One call, for the picked camera: the browser's own was never asked for.
    expect((await order(page)).filter((c) => c === 'gum')).toHaveLength(1);
    expect((await lastAsked(page)).camera).toBe(camera);

    // The other app lets go: Try again opens the same camera.
    await page.evaluate(() => {
      delete (window as unknown as { __gumError?: string }).__gumError;
    });
    await blocked.getByRole('button', { name: 'Try again' }).click();
    await expect(lists).toBeVisible();
    expect((await lastAsked(page)).camera).toBe(camera);
    expect((await inPreview(page)).camera).toBe(camera);
  });

  test('an audio story has the Microphone list only (REQ-SHR-158)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page);
    await toUpload(page, 'Audio');
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on microphone' }).click();
    const lists = recorderScreen(page, 'devices');
    await expect(lists.getByRole('combobox')).toHaveCount(1);
    await expect(
      lists.getByRole('combobox', { name: 'Microphone' }),
    ).toBeVisible();
  });
});
