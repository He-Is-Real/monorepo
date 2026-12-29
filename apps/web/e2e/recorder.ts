import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from './policy-watch';
import { DEVICES } from './devices';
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

export type MediaFormat = 'Video' | 'Audio';

/** What the page calls a video or audio story's file. */
export const fileName = (format: MediaFormat) =>
  format === 'Video' ? 'video' : 'audio file';

/** Choose → consent → Prepare → the Title step, as a new video or audio story. */
export async function toTitle(page: Page, format: MediaFormat = 'Video') {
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
  await fromPrepare(page, format);
}

/** Prepare → the Title step. */
export async function fromPrepare(page: Page, format: MediaFormat = 'Video') {
  await page
    .getByRole('button', { name: `Upload my ${fileName(format)}` })
    .click();
  await step(page, 'Give your story a title');
}

/** On the Title step: a title, then Continue to the upload step (the story is saved by then). */
export async function giveTitle(
  page: Page,
  title: string,
  format: MediaFormat = 'Video',
) {
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, `Upload your ${fileName(format)}`);
}

/** From the upload step, or a later one, back to the Title step. */
export async function backToTitle(page: Page) {
  await page.getByRole('button', { name: /^\d\. Title/ }).click();
  await step(page, 'Give your story a title');
}

/** Choose → consent → Prepare → Title → the upload step, as a new video or audio story. */
export async function toUpload(
  page: Page,
  format: MediaFormat = 'Video',
  title = 'Recorded in the page',
) {
  await toTitle(page, format);
  await giveTitle(page, title, format);
}

/** Chrome on an Android phone: a browser that opens the camera app from `capture`. */
export const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

/** How this Chromium is made to behave, from the page's first script. */
export interface Imitation {
  /** The types MediaRecorder says it records (`isTypeSupported`); all of Chromium's when unset. */
  types?: string[];
  /** No MediaRecorder at all (an old browser). */
  noRecorder?: boolean;
  /**
   * The browser's user agent (an in-app browser, a touch-screen computer). Unset: Chrome on an
   * Android phone on a touch project (headless Chromium keeps its desktop one there), Chromium's
   * own on a computer.
   */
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
 * was asked for), `__inClick` (for each call, whether the person's click or key press was still
 * live: the browser's user activation), `__calls` (in order, each call to getUserMedia `gum`,
 * `permissions.query` `query` and `enumerateDevices` `enumerate`), `__streams` (what it gave), `__recorders` and `__recorderOptions` (each
 * MediaRecorder and its options) and `__noMemory` (putting a recording together fails, as on a
 * phone short of memory).
 */
export async function imitate(page: Page, as: Imitation = {}) {
  const touch = DEVICES.find(
    (d) => d.name === test.info().project.name,
  )?.mobile;
  if (touch && !as.userAgent) as = { ...as, userAgent: ANDROID_CHROME };
  await page.addInitScript((as: Imitation) => {
    const w = window as unknown as Record<string, unknown>;
    w['__constraints'] = [];
    w['__inClick'] = [];
    w['__calls'] = [];
    const log = (call: string) => (w['__calls'] as string[]).push(call);
    w['__streams'] = [];
    w['__recorders'] = [];
    if (as.userAgent) {
      const ua = as.userAgent;
      Object.defineProperty(Navigator.prototype, 'userAgent', {
        get: () => ua,
      });
      // A Chromium browser's client hints agree with its user agent.
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        get: () => ({ mobile: /\bMobile\b/.test(ua) }),
      });
    }
    const permission = as.permission;
    if (navigator.permissions) {
      const query = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (d: PermissionDescriptor) => {
        log('query');
        return permission && ['camera', 'microphone'].includes(d.name)
          ? Promise.resolve({ state: permission } as PermissionStatus)
          : query(d);
      };
    }
    const md = navigator.mediaDevices;
    if (md) {
      const enumerate = md.enumerateDevices.bind(md);
      md.enumerateDevices = () => {
        log('enumerate');
        return enumerate();
      };
      const real = md.getUserMedia.bind(md);
      md.getUserMedia = async (c?: MediaStreamConstraints) => {
        log('gum');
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

/** From here on, the camera calls are counted afresh. */
export const clearCalls = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __inClick: boolean[]; __calls: string[] };
    w.__inClick = [];
    w.__calls = [];
  });

/**
 * The page's calls since `clearCalls`, in order: getUserMedia `gum`, `permissions.query` `query`
 * and `enumerateDevices` `enumerate`.
 */
export const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);

/** For each getUserMedia call since `clearCalls`, whether the person's click or key press was live. */
export const inClick = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __inClick: boolean[] }).__inClick,
  );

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

/** A public story hearted on this device, not yet offered to an account. */
export async function heartOnThisDevice(page: Page) {
  await page.addInitScript(
    (hearts) => {
      if (window.localStorage.getItem('e2e-seeded')) return;
      window.localStorage.setItem('e2e-seeded', '1');
      window.localStorage.setItem('heisreal:device-hearts', hearts);
    },
    JSON.stringify({ v: 1, hearts: [{ id: 'browse_01', at: Date.now() }] }),
  );
}
