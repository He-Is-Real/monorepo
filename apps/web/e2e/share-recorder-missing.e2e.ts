import { expect, type Page, test } from './policy-watch';
import {
  clearCalls,
  FAKE_MEDIA,
  imitate,
  inClick,
  order,
  person,
  recorderScreen,
  toUpload,
} from './recorder';

// The recorder on a computer that has a camera but no microphone, or the other way round (the
// owner's report, 2026-12-13: three cameras allowed in Chrome, no microphone set up, and the page
// said it couldn't find a camera and microphone). `machine` stands in for the computer: what
// enumerateDevices lists and how getUserMedia answers, as Chrome does (NotFoundError, with no
// question shown, when a kind asked for has no device). A stream it gives is Chromium's fake one.
// Chromium only (PRIN-10).

test.use(FAKE_MEDIA);

interface Device {
  id: string;
  label: string;
}

interface Machine {
  cameras: Device[];
  microphones: Device[];
}

/**
 * The computer's cameras and microphones, from the page's first script (before `imitate`, so
 * its counting wraps this). `window.__machine` can be changed later (a camera unplugged).
 */
async function machine(page: Page, m: Machine) {
  await page.addInitScript((m: Machine) => {
    const w = window as unknown as { __machine: Machine };
    w.__machine = m;
    const md = navigator.mediaDevices;
    const real = md.getUserMedia.bind(md);
    const missing = () => {
      throw new DOMException('Requested device not found', 'NotFoundError');
    };
    md.enumerateDevices = async () =>
      [
        ...w.__machine.cameras.map((d) => ['videoinput', d] as const),
        ...w.__machine.microphones.map((d) => ['audioinput', d] as const),
      ].map(
        ([kind, d]) =>
          ({
            kind,
            deviceId: d.id,
            label: d.label,
            groupId: '',
            toJSON: () => ({}),
          }) as MediaDeviceInfo,
      );
    md.getUserMedia = async (c?: MediaStreamConstraints) => {
      const { cameras, microphones } = w.__machine;
      if (c?.audio && !microphones.length) missing();
      if (c?.video && !cameras.length) missing();
      return real({ audio: !!c?.audio, video: !!c?.video });
    };
  }, m);
}

const MIC = { id: 'mic-1', label: 'Headset microphone' };
/** The owner's three cameras, the OBSBOT virtual one first (Chrome's default in their panel). */
const OBSBOT = {
  id: 'cam-obsbot',
  label: 'OBSBOT Meet SE StreamCamera (3564:fefe)',
};
const WEBCAM = { id: 'cam-usb', label: 'USB webcam' };
const BUILT_IN = { id: 'cam-built-in', label: 'Integrated camera' };

/** Record now → Turn on camera, and where the recorder lands. */
async function turnOn(page: Page) {
  await page.getByRole('button', { name: 'Record now' }).click();
  await clearCalls(page);
  await page.getByRole('button', { name: 'Turn on camera' }).click();
}

const ready = (page: Page) =>
  expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'a computer');
  });

  test('cameras but no microphone: the page says the microphone is missing, not the camera (REQ-SHR-155, REQ-SHR-166)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await machine(page, {
      cameras: [OBSBOT, WEBCAM, BUILT_IN],
      microphones: [],
    });
    await imitate(page);
    await toUpload(page);
    await turnOn(page);
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked.getByRole('alert')).toHaveText(
      'We couldn’t find a microphone, so your browser didn’t ask to use your camera. A video needs both. Plug a microphone in, or turn it on in this device’s settings, then choose Try again.',
    );
    await expect(blocked).toHaveAttribute('data-problem', 'no-microphone');
    // getUserMedia is still asked first, from the click (REQ-SHR-165).
    expect((await order(page))[0]).toBe('gum');
    expect((await inClick(page))[0]).toBe(true);
    // Plugged in, Try again turns the camera on.
    await page.evaluate((mic) => {
      (window as unknown as { __machine: Machine }).__machine.microphones = [
        mic,
      ];
    }, MIC);
    await blocked.getByRole('button', { name: 'Try again' }).click();
    await ready(page);
  });

  test("the recorder couldn't start: one error report with the outcome, the error name and which devices were listed, never their names (REQ-ERR-046)", async ({
    page,
    request,
  }) => {
    await person(page, request);
    await machine(page, { cameras: [OBSBOT, WEBCAM], microphones: [] });
    await imitate(page);
    const bodies: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/v1/error-reports'))
        bodies.push(r.postDataJSON() as Record<string, unknown>);
    });
    await toUpload(page);
    await turnOn(page);
    await expect(recorderScreen(page, 'blocked')).toHaveAttribute(
      'data-problem',
      'no-microphone',
    );
    const recorder = () =>
      bodies.filter((b) => b['kind'] === 'recorder_not_started');
    await expect.poll(() => recorder().length).toBe(1);
    expect(recorder()[0]).toEqual({
      reference: expect.any(String),
      route: expect.stringMatching(/^\/share/),
      kind: 'recorder_not_started',
      recorder: {
        outcome: 'no_microphone',
        errorName: 'NotFoundError',
        cameraListed: true,
        microphoneListed: false,
      },
    });
    expect(JSON.stringify(bodies)).not.toMatch(/OBSBOT|webcam|cam-/i);
    // Reporting never comes before the camera: getUserMedia is still first, from the click.
    expect((await order(page))[0]).toBe('gum');
    expect((await inClick(page))[0]).toBe(true);
  });

  test('a microphone but no camera: the page says the camera is missing (REQ-SHR-155, REQ-SHR-166)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await machine(page, { cameras: [], microphones: [MIC] });
    await imitate(page);
    await toUpload(page);
    await turnOn(page);
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked.getByRole('alert')).toHaveText(
      'We couldn’t find a camera, so your browser didn’t ask to use it. Plug one in, or turn it on in this device’s settings, then choose Try again.',
    );
    await expect(blocked).toHaveAttribute('data-problem', 'no-camera');
  });

  test('neither a camera nor a microphone: the page says both are missing (REQ-SHR-155, REQ-SHR-166)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await machine(page, { cameras: [], microphones: [] });
    await imitate(page);
    await toUpload(page);
    await turnOn(page);
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked.getByRole('alert')).toHaveText(
      'We couldn’t find a camera and microphone on this device, so your browser didn’t ask to use them. Plug them in, or turn them on in this device’s settings, then choose Try again.',
    );
    await expect(blocked).toHaveAttribute('data-problem', 'missing');
  });

  test('not found, and the browser can’t list its devices: the page blames neither the camera nor the microphone (REQ-SHR-155, REQ-SHR-166)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await machine(page, { cameras: [OBSBOT], microphones: [] });
    await page.addInitScript(() => {
      navigator.mediaDevices.enumerateDevices = () =>
        Promise.reject(new DOMException('No lists', 'NotSupportedError'));
    });
    await imitate(page);
    await toUpload(page);
    await turnOn(page);
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked.getByRole('alert')).toHaveText(
      'We couldn’t find the camera or microphone this needs, so your browser didn’t ask to use them. Check both are plugged in or turned on in this device’s settings, then choose Try again.',
    );
    await expect(blocked).toHaveAttribute('data-problem', 'not-found');
    await expect(
      blocked.getByRole('button', { name: 'Try again' }),
    ).toHaveCount(1);
  });

  test('an audio story with no microphone: the page says the microphone is missing and why the browser didn’t ask (REQ-SHR-155, REQ-SHR-166)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await machine(page, { cameras: [OBSBOT], microphones: [] });
    await imitate(page);
    await toUpload(page, 'Audio');
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on microphone' }).click();
    const blocked = recorderScreen(page, 'blocked');
    await expect(blocked.getByRole('alert')).toHaveText(
      'We couldn’t find a microphone, so your browser didn’t ask to use it. Plug one in, or turn it on in this device’s settings, then choose Try again.',
    );
    await expect(blocked).toHaveAttribute('data-problem', 'missing');
  });
});
