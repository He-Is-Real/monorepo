import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, type Page } from './policy-watch';
import { STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// What the share page's recorder tests share (share-recorder.e2e.ts, and the iPhone-style
// share-recorder-apple.e2e.ts): Chromium's fake camera and microphone, a person on the stub
// api-user, the way to the upload step, and `imitate`, which makes this Chromium behave as
// another browser does (what it can record, how getUserMedia refuses, an in-app browser) and
// lets a test cut the camera, hide the page or break the recorder the way an iPhone does.
// Chromium only (PRIN-10): no Safari or WebKit.

/**
 * The browser's fake camera and microphone, its permission prompt answering Allow: Chromium's in
 * CI, and Firefox's for a local `E2E_BROWSER=firefox` run (which records WebM and Ogg for real).
 */
export const FAKE_MEDIA = {
  launchOptions:
    process.env['E2E_BROWSER'] === 'firefox'
      ? {
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
          },
        }
      : {
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
          ],
        },
};

const SHARE = `${WEB_SIGNED_IN_URL}/share`;
const ART9 = /I agree to the testimony consent/;

export interface Upload {
  id: string;
  story: string;
  length: number | null;
  received: number;
  done: boolean;
  contentType: string;
  durationSeconds: number | null;
}

/** A new person on the stub api-user, signed in on this page. */
export async function person(
  page: Page,
  request: APIRequestContext,
  settings: Record<string, number> = {},
) {
  const id = randomUUID().replace(/-/g, '');
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: { settings },
  });
  expect(res.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  return {
    /** RequestUpload calls made, and what each video was asked for with and received. */
    uploads: async () =>
      (await (
        await request.get(`${STUB_USER_URL}/__e2e/sessions/${id}/uploads`)
      ).json()) as { requests: number; videos: Upload[] },
    /** What the TUS server does with the next PATCHes: hold them until told otherwise. */
    tus: async (set: { hold: boolean }) =>
      expect(
        (
          await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}/tus`, {
            data: set,
          })
        ).status(),
      ).toBe(204),
    /** Sets which versions this person agreed to, so a newer one asks again. */
    agreements: async (set: { terms?: number; testimony?: number }) =>
      expect(
        (
          await request.post(
            `${STUB_USER_URL}/__e2e/sessions/${id}/agreements`,
            { data: set },
          )
        ).status(),
      ).toBe(204),
  };
}

export const step = (page: Page, name: string) =>
  expect(page.getByRole('heading', { level: 2, name })).toBeFocused();

/** Choose → consent → Prepare → the upload step, with a title, as a new video or audio story. */
export async function toUpload(
  page: Page,
  format: 'Video' | 'Audio' = 'Video',
) {
  await page.goto(SHARE);
  const noun = format === 'Video' ? 'video' : 'audio';
  await page
    .locator('label')
    .filter({
      hasText: `Upload a${format === 'Audio' ? 'n audio' : ' video'} file`,
    })
    .click();
  await page.getByRole('button', { name: `Share my ${noun}` }).click();
  await step(page, 'Your story and your data');
  await page.locator('label').filter({ hasText: ART9 }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, 'Prepare your story');
  const file = format === 'Video' ? 'video' : 'audio file';
  await page.getByRole('button', { name: `Upload my ${file}` }).click();
  await step(page, `Upload your ${file}`);
  await page.getByLabel('Title').fill('Recorded in the page');
}

/** How this Chromium is made to behave, from the page's first script. */
export interface Imitation {
  /** The types MediaRecorder says it records (`isTypeSupported`); all of Chromium's when unset. */
  types?: string[];
  /** No MediaRecorder at all (an old browser). */
  noRecorder?: boolean;
  /** The browser's user agent (an in-app browser). */
  userAgent?: string;
  /**
   * What the browser says this site's camera and microphone setting is
   * (`navigator.permissions.query`): 'prompt' never answered, 'denied' blocked. Chromium's own when unset.
   */
  permission?: PermissionState;
}

/**
 * Makes this Chromium behave as `as` says, and keeps hooks a test reaches with `page.evaluate`:
 * `__gumError` (getUserMedia refuses with that error's name while set), `__constraints` (what it
 * was asked for), `__inClick` (for each call, whether it came straight from the person's click:
 * the browser's user activation), `__streams` (what it gave), `__recorders` and `__recorderOptions` (each
 * MediaRecorder and its options) and `__noMemory` (putting a recording together fails, as on a
 * phone short of memory).
 */
export async function imitate(page: Page, as: Imitation = {}) {
  await page.addInitScript((as: Imitation) => {
    const w = window as unknown as Record<string, unknown>;
    w['__constraints'] = [];
    w['__inClick'] = [];
    w['__streams'] = [];
    w['__recorders'] = [];
    if (as.userAgent) {
      Object.defineProperty(Navigator.prototype, 'userAgent', {
        get: () => as.userAgent,
      });
    }
    const permission = as.permission;
    if (permission && navigator.permissions) {
      const query = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (d: PermissionDescriptor) =>
        ['camera', 'microphone'].includes(d.name)
          ? Promise.resolve({ state: permission } as PermissionStatus)
          : query(d);
    }
    const md = navigator.mediaDevices;
    if (md) {
      const real = md.getUserMedia.bind(md);
      md.getUserMedia = async (c?: MediaStreamConstraints) => {
        (w['__constraints'] as unknown[]).push(c);
        (w['__inClick'] as boolean[]).push(navigator.userActivation.isActive);
        const error = w['__gumError'] as string | undefined;
        if (error) throw new DOMException('Refused', error);
        const stream = await real(c);
        (w['__streams'] as MediaStream[]).push(stream);
        return stream;
      };
    }
    if (as.noRecorder) {
      delete w['MediaRecorder'];
    } else {
      const Real = window.MediaRecorder;
      const types = as.types;
      class Watched extends Real {
        constructor(s: MediaStream, o?: MediaRecorderOptions) {
          super(s, o);
          w['__recorderOptions'] = o;
          (w['__recorders'] as MediaRecorder[]).push(this);
        }
        static override isTypeSupported(t: string) {
          return types ? types.includes(t) : Real.isTypeSupported(t);
        }
      }
      w['MediaRecorder'] = Watched;
    }
    const RealFile = window.File;
    w['File'] = class extends RealFile {
      constructor(bits: BlobPart[], name: string, o?: FilePropertyBag) {
        if (w['__noMemory'])
          throw new RangeError('Array buffer allocation failed');
        super(bits, name, o);
      }
    };
  }, as);
}

/** The page's last camera or microphone stream's tracks end, as on a locked iPhone. */
export async function cutCamera(page: Page) {
  await page.evaluate(() => {
    const streams = (window as unknown as { __streams: MediaStream[] })
      .__streams;
    for (const t of streams[streams.length - 1].getTracks()) {
      t.stop();
      t.dispatchEvent(new Event('ended'));
    }
  });
}

/** The page is hidden (another app, the screen locked), then shown again. */
export async function hideAndShow(page: Page) {
  await page.evaluate(() => {
    const set = (v: string) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => v,
      });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    set('hidden');
    set('visible');
  });
}

/** The recorder's camera frame, its timer and its buttons. */
export const frame = (page: Page) => page.locator('[data-camera-frame]');
export const timer = (page: Page) => page.locator('[data-recorder-timer]');
export const recorderScreen = (page: Page, which: string) =>
  page.locator(`[data-recorder="${which}"]`);

/** Record now → Turn on camera (or microphone) → Record, until the timer shows a second. */
export async function startRecording(
  page: Page,
  device: 'camera' | 'microphone' = 'camera',
) {
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: `Turn on ${device}` }).click();
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(timer(page)).toContainText('0:01');
}
