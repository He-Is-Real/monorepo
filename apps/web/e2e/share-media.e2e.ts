import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
  type TestInfo,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow, shots } from './helpers';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// Video and audio stories (M2 plan PR 7) on /share, against the stub api-user and its stand-in
// for Bunny Stream's TUS server (stub-api-user.mjs; its answers are checked against api-user.yaml
// in contract.e2e.ts). The real RequestUpload and its database rules are
// apps/api-user/integration/uploads.int-spec.ts and libs/database/integration/uploads.int-spec.ts;
// a real upload to Bunny is the dev behavioural suite's. Each test is its own person.

const SHARE = `${WEB_SIGNED_IN_URL}/share`;
/** The testimony consent's box (plan 4e), before a first story. */
const ART9 = /I agree to the testimony consent/;

interface Video {
  id: string;
  story: string;
  length: number | null;
  received: number;
  done: boolean;
  deleted: boolean;
  /** What arrived, base64. */
  bytes: string | null;
  /** Uploads begun at the TUS server for it. */
  creations?: number;
}

async function person(
  page: Page,
  request: APIRequestContext,
  settings: Record<string, number> = {},
) {
  const id = randomUUID().replace(/-/g, '');
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: {
      settings,
    },
  });
  expect(res.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  const auth = { authorization: `Bearer ${fixtureToken(id)}` };
  return {
    /** A newer version is saved after the page loaded: the person's is older than the latest. */
    agreements: async (set: { terms?: number; testimony?: number }) =>
      expect(
        (
          await request.post(
            `${STUB_USER_URL}/__e2e/sessions/${id}/agreements`,
            { data: set },
          )
        ).status(),
      ).toBe(204),
    /** An admin changes the settings after the page loaded: its numbers are now stale. */
    settings: async (set: Record<string, number>) =>
      expect(
        (
          await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}/settings`, {
            data: set,
          })
        ).status(),
      ).toBe(204),
    /** The agreements the page sent, oldest first. */
    agreed: async () =>
      (
        (await (
          await request.get(`${STUB_USER_URL}/__e2e/sessions/${id}/agreed`)
        ).json()) as {
          requests: { document: string; version: number }[];
        }
      ).requests,
    /** What the TUS server does with the next PATCHes, and how far its clock runs ahead. */
    tus: async (set: {
      fail?: number;
      partial?: number;
      hold?: boolean;
      aheadMs?: number;
    }) =>
      expect(
        (
          await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}/tus`, {
            data: set,
          })
        ).status(),
      ).toBe(204),
    /** RequestUpload calls made, and what reached each video. */
    uploads: async () =>
      (await (
        await request.get(`${STUB_USER_URL}/__e2e/sessions/${id}/uploads`)
      ).json()) as { requests: number; videos: Video[] },
    /** A background write (as processing finishing does) moves the story's version on, nothing else. */
    processed: async (story: string) =>
      expect(
        (
          await request.post(
            `${STUB_USER_URL}/__e2e/sessions/${id}/processed?story=${story}`,
          )
        ).status(),
      ).toBe(204),
    /** Another tab: a merge patch at the version it read. */
    editElsewhere: async (id: string, version: number, patch: object) =>
      expect(
        (
          await request.patch(`${STUB_USER_URL}/v1/stories/${id}`, {
            headers: {
              ...auth,
              'content-type': 'application/merge-patch+json',
              'if-match': `"${version}"`,
            },
            data: patch,
          })
        ).status(),
      ).toBe(200),
    stories: async () =>
      (
        await (
          await request.get(`${STUB_USER_URL}/v1/account/stories`, {
            headers: auth,
          })
        ).json()
      ).data as {
        id: string;
        version: number;
        status: string;
        title: string;
        body: string | null;
        primaryFormat: string;
        media: unknown[];
      }[],
  };
}

const step = (page: Page, name: string) =>
  expect(page.getByRole('heading', { level: 2, name })).toBeFocused();

/** Choose → consent → Prepare → the upload step, as a new video (or audio) story. */
async function toUpload(page: Page, format: 'Video' | 'Audio' = 'Video') {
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
}

/** A file on disk (so a reload can choose the very same one again: same name, size, date). */
function clip(path: string, bytes = 256 * 1024) {
  writeFileSync(path, Buffer.alloc(bytes, 7));
  return path;
}

const FASTSTART = join(__dirname, '../src/lib/fixtures/faststart.mp4');
const INCOMPLETE =
  'This file looks incomplete. If it’s stored in the cloud, download it to your device first, or choose another file.';

/** An MP4's top-level boxes, whole. */
function topBoxes(file: Buffer) {
  const boxes: { type: string; bytes: Buffer }[] = [];
  for (let at = 0; at < file.length;) {
    const size = file.readUInt32BE(at);
    expect(size).toBeGreaterThanOrEqual(8);
    boxes.push({
      type: file.toString('latin1', at + 4, at + 8),
      bytes: file.subarray(at, at + size),
    });
    at += size;
  }
  return boxes;
}

/** The file with tracks no browser knows, and `seconds` as the length in its header. */
function unplayable(file: Buffer, seconds: number): Buffer {
  const out = Buffer.from(file);
  for (let at = out.indexOf('trak'); at >= 0; at = out.indexOf('trak', at + 4))
    out.write('zzzz', at, 'latin1');
  // `mvhd`, version 0: 4 bytes of version and flags, two dates, the timescale, then the length.
  const mvhd = out.indexOf('mvhd') + 4;
  expect(out.readUInt8(mvhd)).toBe(0);
  out.writeUInt32BE(out.readUInt32BE(mvhd + 12) * seconds, mvhd + 16);
  return out;
}

/** Every read of the file called `name` fails, as one that isn't on the device does. */
async function unreadable(page: Page, name: string) {
  await page.addInitScript((name) => {
    const slice = File.prototype.slice;
    File.prototype.slice = function (...args) {
      const part = slice.apply(this, args);
      if (this.name === name)
        part.arrayBuffer = () =>
          Promise.reject(new DOMException('gone', 'NotReadableError'));
      return part;
    };
  }, name);
}

/**
 * Every save of a draft (its merge patch) waits from now until `release`; `reached` settles once
 * the first one is waiting.
 */
async function holdSaves(page: Page) {
  let release = () => undefined as void;
  const released = new Promise<void>((r) => (release = r));
  let reach = () => undefined as void;
  const reached = new Promise<void>((r) => (reach = r));
  await page.route('**/v1/stories/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    reach();
    await released;
    return route.continue();
  });
  return { reached, release };
}

/**
 * Every read of story `id` (its GET) waits from now until `release`; `reached` settles once the
 * first one is waiting.
 */
async function holdReads(page: Page, id: string) {
  let release = () => undefined as void;
  const released = new Promise<void>((r) => (release = r));
  let reach = () => undefined as void;
  const reached = new Promise<void>((r) => (reach = r));
  await page.route(`**/v1/account/stories/${id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    reach();
    await released;
    return route.continue();
  });
  return { reached, release };
}

/**
 * The browser's clock, installed before the page loads (call before any navigation). It runs as
 * usual until `pause`; then a pause in typing (the draft's autosave waits 1.2 s) passes only
 * when `typingPause` says so, so no race below depends on timing or machine load.
 */
async function controlledClock(page: Page) {
  await page.clock.install();
  return {
    /** Stops the clock just ahead of the page's time (read again if that has passed already). */
    pause: async () => {
      for (;;) {
        const at = await page.evaluate(() => Date.now() + 50);
        try {
          await page.clock.pauseAt(at);
          return;
        } catch (err) {
          if (!String(err).includes('Cannot fast-forward to the past'))
            throw err;
        }
      }
    },
    /** The autosave's wait after the last edit (use-draft.ts, DEBOUNCE_MS), passed at once. */
    typingPause: () => page.clock.runFor(1200),
    resume: () => page.clock.resume(),
  };
}

/**
 * The page has run every task already queued (each hop is a message, which the paused clock
 * doesn't hold), React's render included.
 */
const settled = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((done) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done();
        channel.port2.postMessage(null);
      });
    }
  });

/** A second draft, a video story with its title, made from Choose; then both drafts are listed. */
async function videoDraft(
  page: Page,
  me: { stories: () => Promise<unknown[]> },
) {
  await page.getByRole('button', { name: '1. Choose' }).click();
  await step(page, 'How would you like to share?');
  await page
    .locator('label')
    .filter({ hasText: 'Upload a video file' })
    .click();
  await page.getByRole('button', { name: 'Share my video' }).click();
  await step(page, 'Prepare your story');
  await page.getByRole('button', { name: 'Upload my video' }).click();
  await step(page, 'Upload your video');
  await page.getByLabel('Title').fill('Twenty years of searching');
  await expect.poll(async () => (await me.stories()).length).toBe(2);
}

/** Follows the site's own link (a phone's is in the menu), so Next keeps the share page's state. */
async function follow(page: Page, name: 'About' | 'Share your story') {
  const menu = page.getByRole('button', { name: 'Menu' });
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole('banner')
    .getByRole('link', { name, exact: true })
    .click();
}

/** Continue on a draft in Choose's list: it opens at once (the consent is agreed already). */
async function carryOn(page: Page, title: string, heading: string) {
  await page.getByRole('button', { name: `Continue “${title}”` }).click();
  await step(page, heading);
}

/** An audio draft with its title and file, open on its upload step. */
async function audioDraft(page: Page, info: TestInfo) {
  await toUpload(page, 'Audio');
  await page.getByLabel('Title').fill('My testimony, spoken');
  await page
    .getByLabel('Choose a file')
    .setInputFiles(clip(info.outputPath('spoken.mp3')));
  await expect(page.getByText(/^Uploaded: spoken\.mp3/)).toBeVisible();
}

type Person = Awaited<ReturnType<typeof person>>;
interface Draft {
  id: string;
  title: string;
  /** Its one file at the video host. */
  video: string;
}

/** The person's one story, an audio draft with its file uploaded: what it is now. */
async function openDraft(me: Person): Promise<Draft> {
  const [story] = await me.stories();
  const files = (await me.uploads()).videos.filter((v) => v.story === story.id);
  expect(files.map((v) => [v.done, v.deleted])).toEqual([[true, false]]);
  return { id: story.id, title: story.title, video: files[0].id };
}

/**
 * The draft is as it was (same story, title and file, still a draft with that file), and its
 * Continue on Choose still opens it.
 */
async function draftKept(page: Page, me: Person, draft: Draft) {
  const story = (await me.stories()).find((s) => s.id === draft.id);
  expect(
    story && [
      story.primaryFormat,
      story.status,
      story.title,
      story.media.length,
    ],
  ).toEqual(['audio', 'editing', draft.title, 1]);
  const files = (await me.uploads()).videos.filter((v) => v.story === draft.id);
  expect(files.map((v) => [v.id, v.done, v.deleted])).toEqual([
    [draft.video, true, false],
  ]);
  await page.getByRole('button', { name: '1. Choose' }).click();
  await carryOn(page, draft.title, 'Upload your audio file');
  await expect(page.getByLabel('Title')).toHaveValue(draft.title);
  // Its own file, as uploaded earlier in this visit.
  await expect(page.getByText(/^Uploaded: spoken\.mp3/)).toBeVisible();
}

const phase = (page: Page) => page.locator('[data-upload-phase]');
/** The page's alert saying this (Next.js keeps an empty route announcer alert too). */
const alert = (page: Page, text: string) =>
  page.getByRole('alert').filter({ hasText: text });

test('the upload step fits the screen before and after the upload, with 44 px targets', async ({
  page,
  request,
}, info) => {
  await person(page, request);
  await toUpload(page);
  const fits = async (name: string) => {
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
    await shots(page, info.project.name, 'light', `share-${name}`, {
      signedIn: true,
    });
  };
  await expect(
    page.getByText(/MP4, MOV or WebM, up to 4 GB and 15 minutes/),
  ).toBeVisible();
  await fits('upload');
  await page.getByLabel('Title').fill('Twenty years of searching');
  await page
    .getByLabel('Choose a file')
    .setInputFiles(clip(info.outputPath('clip.mp4')));
  await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
  await expect(phase(page)).toHaveAttribute('data-upload-phase', 'done');
  await fits('upload-done');
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('a video story goes all the way to “waiting for review”, with all of its file', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('Twenty years of searching');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Hope', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await expect(page.getByText('Your video', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');

    const [story] = await me.stories();
    expect(story).toMatchObject({
      status: 'pending',
      primaryFormat: 'video',
      media: [expect.anything()],
    });
    const { videos } = await me.uploads();
    expect(videos).toMatchObject([
      { story: story.id, length: 256 * 1024, received: 256 * 1024, done: true },
    ]);
  });

  test('a video’s optional text is its “Your story”: Review and submit offers to add it, and it is the story’s one text (REQ-SHR-001, REQ-SHR-023, REQ-SHR-174)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('Twenty years of searching');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Hope', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    const row = page
      .locator('dt', { hasText: /^Your story$/ })
      .locator('xpath=..');
    await expect(row.locator('dd').first()).toHaveText('None added (optional)');
    const add = page.getByRole('button', { name: 'Add your story' });
    await expect(add).toHaveText('Add');
    await expectAllTargets(page);
    await add.click();
    await step(page, 'Add some details');

    const box = page.getByLabel('Your story (optional)', { exact: true });
    await expect(page.getByRole('main').locator('textarea')).toHaveCount(1);
    await box.fill('How a stranger’s kindness led me home.');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await expect(row.locator('dd').first()).toHaveText(
      'How a stranger’s kindness led me home.',
    );
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    const [story] = await me.stories();
    expect(story).toMatchObject({
      status: 'pending',
      body: 'How a stranger’s kindness led me home.',
    });
    expect(story).not.toHaveProperty('description');
  });

  test('a phone video’s location and make never leave the device (M2, REQ-SHR-117)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('Filmed somewhere');
    // A MOV as a phone writes one: its location and the phone's make and model in QuickTime's
    // keys and `loci` (apps/web/src/lib/fixtures).
    const path = join(__dirname, '../src/lib/fixtures/phone.mov');
    const original = readFileSync(path);
    expect(original.includes('51.5074')).toBe(true);
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: phone\.mov/)).toBeVisible();
    // What reached the TUS server: all of it, the same size, with neither the location nor the
    // phone in it.
    const [video] = (await me.uploads()).videos;
    expect(video).toMatchObject({
      length: original.length,
      received: original.length,
      done: true,
    });
    const uploaded = Buffer.from(video.bytes ?? '', 'base64');
    expect(uploaded.length).toBe(original.length);
    for (const marker of ['51.5074', 'ISO6709', 'loci', 'TestPhone']) {
      expect([marker, uploaded.includes(marker)]).toEqual([marker, false]);
    }
  });

  test('shows the upload’s progress, and pauses and resumes it (REQ-SHR-049)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await me.tus({ hold: true });
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    const bar = page.getByRole('progressbar', { name: 'Uploading clip.mp4' });
    await expect(bar).toBeVisible();
    await expect(
      page.getByText(/uploaded\. Keep this page open/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByText(/^Paused at \d+%/)).toBeVisible();
    // Continue isn't offered while the file is unfinished.
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(alert(page, 'hasn’t finished uploading')).toBeVisible();
    await me.tus({ hold: false });
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const { videos } = await me.uploads();
    expect(videos).toMatchObject([{ done: true, received: 256 * 1024 }]);
  });

  test('a failed upload keeps the draft and carries on when tried again', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await me.tus({ fail: 1 });
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(alert(page, 'The upload stopped')).toBeVisible();
    expect(await me.stories()).toMatchObject([
      { status: 'editing', primaryFormat: 'video' },
    ]);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const { requests, videos } = await me.uploads();
    // The same video: trying again carried on, it didn't start another.
    expect([requests, videos.length, videos[0].done]).toEqual([1, 1, true]);
  });

  test('cancelling stops the upload and keeps the draft to come back to', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await me.tus({ hold: true });
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByRole('progressbar')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(page.getByText(/^Upload cancelled\./)).toBeVisible();
    await expect(page.getByRole('progressbar')).toHaveCount(0);
    expect((await me.uploads()).videos).toMatchObject([{ done: false }]);
    expect(await me.stories()).toMatchObject([{ status: 'editing' }]);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(alert(page, 'Choose your video to upload.')).toBeVisible();
  });

  // Part 1a (Joel, 2026-11-10): "Upload another file" opens the story at its upload, which says
  // the file couldn't be used until a new one is in.
  test('a story whose video couldn’t be used: another file, then “your new file is in” (REQ-PRO-009)', async ({
    page,
    request,
  }, info) => {
    const id = randomUUID().replace(/-/g, '');
    expect(
      (
        await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
          data: {
            testimony: 3,
            stories: [
              {
                id: 's_unusable',
                status: 'editing',
                title: 'The night I stopped running',
                primaryFormat: 'video',
                videoId: randomUUID(),
                uploaded: true,
                themeIds: ['healing'],
                submittedAt: '2026-10-20T12:00:00.000Z',
                mediaProblem: 'unusable',
                unusableFile: 'recording',
              },
            ],
          },
        })
      ).status(),
    ).toBe(204);
    await page.addInitScript((session) => {
      window.localStorage.setItem('e2e-session', session);
    }, id);
    await page.goto(`${SHARE}?draft=s_unusable`);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(page.locator('[data-media-problem="unusable"]')).toHaveText(
      'We couldn’t read your video file. Please try uploading it again. If that doesn’t work, export it as an MP4 and upload that.',
    );
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('again.mp4')));
    await expect(page.getByText(/^Uploaded: again\.mp4/)).toBeVisible();
    await expect(page.locator('[data-media-problem="replaced"]')).toHaveText(
      'Thanks, your new file is in. Send it when you’re ready.',
    );
  });

  const LONGER = (what: string, most: string) =>
    `Your ${what} is longer than we can take. Trim it to ${most} or less, then upload it again.`;
  const BIGGER = (what: string, most: string, how: string) =>
    `Your ${what} is bigger than we can take. Make it ${most} or less, for example by exporting it ${how}, then upload it again.`;
  // The limit named is the person's own: a trusted submitter's is higher.
  for (const [format, noun, reason, trusted, words] of [
    ['video', 'video', 'too_long', false, LONGER('video', '15 minutes')],
    ['video', 'video', 'too_long', true, LONGER('video', '180 minutes')],
    [
      'audio',
      'recording',
      'too_long',
      false,
      LONGER('recording', '15 minutes'),
    ],
    ['video', 'video', 'too_big', false, BIGGER('video', '4 GB', 'at 1080p')],
    ['video', 'video', 'too_big', true, BIGGER('video', '10 GB', 'at 1080p')],
    [
      'audio',
      'recording',
      'too_big',
      false,
      BIGGER('recording', '500 MB', 'as an MP3'),
    ],
    [
      'audio',
      'recording',
      'unreadable',
      false,
      'We couldn’t read your recording file. Please try uploading it again. If that doesn’t work, export it as an MP3 and upload that.',
    ],
  ] as const) {
    const rule = {
      too_long: 'REQ-PRO-039, REQ-PRO-041',
      too_big: 'REQ-PRO-040, REQ-PRO-041',
      unreadable: 'REQ-PRO-007',
    }[reason];
    test(`a story sent back with a ${noun} that is ${reason}${trusted ? ', from a trusted submitter,' : ''} says so and how to fix it, at the upload step and on “Review and submit” (${rule})`, async ({
      page,
      request,
    }) => {
      const id = randomUUID().replace(/-/g, '');
      const seeded = await request.post(
        `${STUB_USER_URL}/__e2e/sessions/${id}`,
        {
          data: {
            testimony: 3,
            trusted,
            stories: [
              {
                id: 's_long',
                status: 'editing',
                title: 'All of it',
                primaryFormat: format,
                videoId: randomUUID(),
                uploaded: true,
                processing: 'failed',
                themeIds: ['healing'],
                submittedAt: '2026-10-20T12:00:00.000Z',
                mediaProblem: 'unusable',
                unusableFile: 'recording',
                unusableReason: reason,
              },
            ],
          },
        },
      );
      expect(seeded.status()).toBe(204);
      await page.addInitScript((session) => {
        window.localStorage.setItem('e2e-session', session);
      }, id);
      await page.goto(`${SHARE}?draft=s_long`);
      await expect(
        page.getByRole('heading', {
          level: 2,
          name: `Upload your ${format === 'audio' ? 'audio file' : 'video'}`,
        }),
      ).toBeVisible();
      await expect(page.locator('[data-media-problem="unusable"]')).toHaveText(
        words,
      );
      for (const next of ['Add some details', 'Review and submit']) {
        await page
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await step(page, next);
      }
      await expect(page.getByRole('main')).toContainText(words);
      await expectNoHorizontalOverflow(page);
    });
  }

  // Codex r4 F2: the upload this tab finished before the file was judged unusable is kept by the
  // tab, but isn't the new file: only an upload after the failure is.
  test('back in the tab that uploaded a file that then couldn’t be used: asks for another, not “your new file is in” (REQ-PRO-010)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('first.mp4')));
    await expect(page.getByText(/^Uploaded: first\.mp4/)).toBeVisible();
    const [{ id }] = await me.stories();
    // Bunny then fails it for good and the site sends the story back (as api-user would say),
    // until a new upload replaces it.
    let failed = true;
    await page.route(`**/v1/account/stories/${id}`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch({
        headers: { ...route.request().headers(), 'if-none-match': '' },
      });
      const body = await response.json();
      body.mediaProblem = failed ? 'unusable' : null;
      body.unusableFile = 'recording';
      return route.fulfill({ response, json: body });
    });
    await page.goto(`${SHARE}?draft=${id}`);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(page.getByText(/^Uploaded: first\.mp4/)).toBeVisible();
    await expect(page.locator('[data-media-problem="unusable"]')).toHaveText(
      'We couldn’t read your video file. Please try uploading it again. If that doesn’t work, export it as an MP4 and upload that.',
    );
    await expect(page.locator('[data-media-problem="replaced"]')).toHaveCount(
      0,
    );
    failed = false;
    await page
      .getByLabel('Choose another file')
      .setInputFiles(clip(info.outputPath('second.mp4')));
    await expect(page.getByText(/^Uploaded: second\.mp4/)).toBeVisible();
    await expect(page.locator('[data-media-problem="replaced"]')).toHaveText(
      'Thanks, your new file is in. Send it when you’re ready.',
    );
  });

  // Joel, 2026-11-14: an audio story's picture video couldn't be used:
  // the recording is asked for again, and a picture if they like.
  test('a story whose picture couldn’t be used asks for the recording again (REQ-PRO-008)', async ({
    page,
    request,
  }) => {
    const id = randomUUID().replace(/-/g, '');
    expect(
      (
        await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
          data: {
            testimony: 3,
            stories: [
              {
                id: 's_picture',
                status: 'editing',
                title: 'Singing again',
                primaryFormat: 'audio',
                videoId: randomUUID(),
                uploaded: true,
                themeIds: ['healing'],
                submittedAt: '2026-10-20T12:00:00.000Z',
                mediaProblem: 'unusable',
                unusableFile: 'picture',
              },
            ],
          },
        })
      ).status(),
    ).toBe(204);
    await page.addInitScript((session) => {
      window.localStorage.setItem('e2e-session', session);
    }, id);
    await page.goto(`${SHARE}?draft=s_picture`);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your audio file' }),
    ).toBeVisible();
    await expect(page.locator('[data-media-problem="picture"]')).toHaveText(
      'We couldn’t use your picture. Please upload your recording again, and a picture if you like.',
    );
    await expect(page.locator('[data-media-problem="unusable"]')).toHaveCount(
      0,
    );
  });

  // Joel's report (2026-12-11): an audio story saved as a draft, then a new video story with
  // that draft still on the page from the visit before, wouldn't take a video file.
  test('after “Save Draft and Exit” on an audio story, “New story” starts at Choose and a new video story takes a video (REQ-SHR-001, REQ-SHR-003)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page, 'Audio');
    await page.getByLabel('Title').fill('My testimony, spoken');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('spoken.mp3')));
    await expect(page.getByText(/^Uploaded: spoken\.mp3/)).toBeVisible();
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect(page).toHaveURL(/\/account/);
    // A link, so the page keeps what it had (Next keeps a page's state between visits).
    await page.getByRole('link', { name: 'New story' }).click();
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'How would you like to share?',
      }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share$/);
    await page
      .locator('label')
      .filter({ hasText: 'Upload a video file' })
      .click();
    await page.getByRole('button', { name: 'Share my video' }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Upload my video' }).click();
    await step(page, 'Upload your video');
    await expect(page.getByLabel('Title')).toHaveValue('');
    await page.getByLabel('Title').fill('Twenty years of searching');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const stories = await me.stories();
    expect(
      stories.map((s) => [s.primaryFormat, s.status, s.media.length]).sort(),
    ).toEqual([
      ['audio', 'editing', 1],
      ['video', 'editing', 1],
    ]);
  });

  test('back on Choose from an audio draft, “Share my video” starts a new video story and leaves the draft as it was (REQ-SHR-001, REQ-SHR-003, REQ-SHR-164)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await audioDraft(page, info);
    const draft = await openDraft(me);
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .locator('label')
      .filter({ hasText: 'Upload a video file' })
      .click();
    await page.getByRole('button', { name: 'Share my video' }).click();
    // Agreed to the testimony consent earlier in this visit: not asked again.
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Upload my video' }).click();
    await step(page, 'Upload your video');
    await expect(page.getByLabel('Title')).toHaveValue('');
    await page.getByLabel('Title').fill('Twenty years of searching');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const video = (await me.stories()).filter((s) => s.id !== draft.id);
    expect(
      video.map((s) => [s.primaryFormat, s.status, s.title, s.media.length]),
    ).toEqual([['video', 'editing', 'Twenty years of searching', 1]]);
    await draftKept(page, me, draft);
  });

  test('back on Choose from an audio draft, “Share my audio” starts a new audio story and leaves the draft as it was (REQ-SHR-001, REQ-SHR-164)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await audioDraft(page, info);
    const draft = await openDraft(me);
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .locator('label')
      .filter({ hasText: 'Upload an audio file' })
      .click();
    await page.getByRole('button', { name: 'Share my audio' }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Upload my audio file' }).click();
    await step(page, 'Upload your audio file');
    // A new story: nothing carried over from the draft.
    await expect(page.getByLabel('Title')).toHaveValue('');
    await expect(page.getByText(/^Uploaded: /)).toHaveCount(0);
    await expect(page.getByText(/^This story already has/)).toHaveCount(0);
    await page.getByLabel('Title').fill('A second testimony');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('second.mp3')));
    await expect(page.getByText(/^Uploaded: second\.mp3/)).toBeVisible();
    const fresh = (await me.stories()).filter((s) => s.id !== draft.id);
    expect(
      fresh.map((s) => [s.primaryFormat, s.status, s.title, s.media.length]),
    ).toEqual([['audio', 'editing', 'A second testimony', 1]]);
    await draftKept(page, me, draft);
  });

  // Codex review of PR 438: the page shown again while the audio draft's edit was still saving.
  test('back on the share page by its link while an edit is saving, the new story waits for the save and the address names no draft (REQ-SHR-001, REQ-SAV-001)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    const clock = await controlledClock(page);
    await audioDraft(page, info);
    const hold = await holdSaves(page);
    await clock.pause();
    await page.getByLabel('Title').fill('My testimony, spoken again');
    await clock.typingPause();
    await hold.reached;
    await clock.resume();
    await follow(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    await follow(page, 'Share your story');
    hold.release();
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'How would you like to share?',
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', {
        name: 'Continue “My testimony, spoken again”',
      }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share$/);
    expect((await me.stories()).map((s) => s.title)).toEqual([
      'My testimony, spoken again',
    ]);
    // A reload starts at Choose again: no draft is named to resume.
    await page.reload();
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'How would you like to share?',
      }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share$/);
  });

  test('while a new story waits for the open draft to save, Choose takes nothing else; then the new story starts (REQ-SHR-001, REQ-SAV-001)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    const clock = await controlledClock(page);
    await audioDraft(page, info);
    const hold = await holdSaves(page);
    await clock.pause();
    await page.getByLabel('Title').fill('My testimony, spoken again');
    await clock.typingPause();
    await hold.reached;
    await clock.resume();
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .locator('label')
      .filter({ hasText: 'Upload a video file' })
      .click();
    const start = page.getByRole('button', { name: 'Share my video' });
    await start.click();
    await expect(start).toBeDisabled();
    await expect(
      page.getByRole('button', { name: /^Continue “/ }).first(),
    ).toBeDisabled();
    hold.release();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Upload my video' }).click();
    await step(page, 'Upload your video');
    await expect(page.getByLabel('Title')).toHaveValue('');
    expect((await me.stories()).map((s) => s.title)).toEqual([
      'My testimony, spoken again',
    ]);
  });

  test('a save of one draft answered after another draft was opened stays with its own draft (REQ-SAV-001)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    const clock = await controlledClock(page);
    await audioDraft(page, info);
    await videoDraft(page, me);
    // Back to the audio draft, whose edit is still saving when the video draft is opened.
    await page.getByRole('button', { name: '1. Choose' }).click();
    await carryOn(page, 'My testimony, spoken', 'Upload your audio file');
    const hold = await holdSaves(page);
    await clock.pause();
    await page.getByLabel('Title').fill('My testimony, spoken again');
    await clock.typingPause();
    await hold.reached;
    await clock.resume();
    await page.getByRole('button', { name: '1. Choose' }).click();
    await carryOn(page, 'Twenty years of searching', 'Upload your video');
    await expect(page.getByLabel('Title')).toHaveValue(
      'Twenty years of searching',
    );
    hold.release();
    const titles = async () =>
      (await me.stories()).map((s) => [s.primaryFormat, s.title]).sort();
    await expect.poll(titles).toEqual([
      ['audio', 'My testimony, spoken again'],
      ['video', 'Twenty years of searching'],
    ]);
    // The video draft still saves as itself.
    await page.getByLabel('Title').fill('Twenty years of searching, found');
    await expect.poll(titles).toEqual([
      ['audio', 'My testimony, spoken again'],
      ['video', 'Twenty years of searching, found'],
    ]);
    await expect(page.getByLabel('Title')).toHaveValue(
      'Twenty years of searching, found',
    );
  });

  test('once the testimony consent is agreed, a new story and Continue on another draft open without asking again (REQ-CON-012, REQ-SHR-003)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await audioDraft(page, info);
    // Straight to Prepare: no consent step (`videoDraft` expects Prepare's heading next).
    await videoDraft(page, me);
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .getByRole('button', { name: 'Continue “My testimony, spoken”' })
      .click();
    await step(page, 'Upload your audio file');
    await expect(page.getByLabel('Title')).toHaveValue('My testimony, spoken');
  });

  // Codex review of PR 438, round 2: the edit's save starts while the other draft is still being
  // read, and is answered only after that draft is on the page.
  test('an edit whose save starts while another draft is being opened stays with its own draft (REQ-SAV-001)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    const clock = await controlledClock(page);
    await audioDraft(page, info);
    await videoDraft(page, me);
    const video = (await me.stories()).find((s) => s.primaryFormat === 'video');
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .getByRole('button', { name: 'Continue “My testimony, spoken”' })
      .click();
    await step(page, 'Upload your audio file');
    const saves = await holdSaves(page);
    const reads = await holdReads(page, video!.id);
    // Edited, then the video draft opened before the edit's pause in typing is over: the clock
    // stays paused, so only opening the other draft starts the save.
    await clock.pause();
    await page.getByLabel('Title').fill('My testimony, spoken again');
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .getByRole('button', { name: 'Continue “Twenty years of searching”' })
      .click();
    await saves.reached;
    await reads.reached;
    reads.release();
    await step(page, 'Upload your video');
    await expect(page.getByLabel('Title')).toHaveValue(
      'Twenty years of searching',
    );
    saves.release();
    const titles = async () =>
      (await me.stories()).map((s) => [s.primaryFormat, s.title]).sort();
    await expect.poll(titles).toEqual([
      ['audio', 'My testimony, spoken again'],
      ['video', 'Twenty years of searching'],
    ]);
    await clock.resume();
    // The video draft still saves as itself, with no "changed in another tab".
    await page.getByLabel('Title').fill('Twenty years of searching, found');
    await expect.poll(titles).toEqual([
      ['audio', 'My testimony, spoken again'],
      ['video', 'Twenty years of searching, found'],
    ]);
    await expect(page.getByText(/changed in another tab/)).toHaveCount(0);
    await expect(page.getByLabel('Title')).toHaveValue(
      'Twenty years of searching, found',
    );
  });

  // Codex review of PR 438, round 3: the edit's save, started as the other draft is opened, is
  // refused (the draft changed in another tab), and the check's read of it answers only after
  // the other draft is on the page. That draft never changed: it is not asked to reload.
  test('a draft changed in another tab, found out only after another draft was opened, asks that other draft for nothing (REQ-SAV-001)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    const clock = await controlledClock(page);
    await audioDraft(page, info);
    await videoDraft(page, me);
    const stories = await me.stories();
    const audio = stories.find((s) => s.primaryFormat === 'audio')!;
    const video = stories.find((s) => s.primaryFormat === 'video')!;
    await page.getByRole('button', { name: '1. Choose' }).click();
    await carryOn(page, 'My testimony, spoken', 'Upload your audio file');
    // Another tab changes the audio draft.
    await me.editElsewhere(audio.id, audio.version, {
      title: 'Spoken, from the other tab',
    });
    const audioReads = await holdReads(page, audio.id);
    const videoReads = await holdReads(page, video.id);
    await clock.pause();
    await page.getByLabel('Title').fill('My testimony, spoken again');
    await page.getByRole('button', { name: '1. Choose' }).click();
    await step(page, 'How would you like to share?');
    await page
      .getByRole('button', { name: 'Continue “Twenty years of searching”' })
      .click();
    // The audio draft's save was refused (412); its check's read and the video draft's read wait.
    await audioReads.reached;
    await videoReads.reached;
    videoReads.release();
    await step(page, 'Upload your video');
    const checked = page.waitForResponse(
      (r) =>
        r.url().endsWith(`/v1/account/stories/${audio.id}`) &&
        r.request().method() === 'GET',
    );
    audioReads.release();
    // The check's answer has reached the page, and the page has run what follows it.
    await (await checked).finished();
    await settled(page);
    await clock.resume();
    await expect(page.getByText(/changed in another tab/)).toHaveCount(0);
    await expect(page.getByLabel('Title')).toHaveValue(
      'Twenty years of searching',
    );
    // The video draft still saves as itself.
    await page.getByLabel('Title').fill('Twenty years of searching, found');
    const titles = async () =>
      (await me.stories()).map((s) => [s.primaryFormat, s.title]).sort();
    await expect.poll(titles).toEqual([
      ['audio', 'Spoken, from the other tab'],
      ['video', 'Twenty years of searching, found'],
    ]);
    await expect(page.getByText(/changed in another tab/)).toHaveCount(0);
    await expect(page.getByLabel('Title')).toHaveValue(
      'Twenty years of searching, found',
    );
    // The audio draft, carried on, is the one asked to reload: its edit is still on this device.
    await page.getByRole('button', { name: '1. Choose' }).click();
    await carryOn(page, 'Spoken, from the other tab', 'Upload your audio file');
    await expect(
      alert(page, 'This story was changed in another tab or window.'),
    ).toBeVisible();
    await expect(page.getByLabel('Title')).toHaveValue(
      'My testimony, spoken again',
    );
  });

  // Codex review of PR 438, round 2: Back to the draft's address, then away again (Forward) and
  // a new story, all while that visit's read of the draft was still on its way.
  test('a draft whose read is overtaken by a new story never replaces it (REQ-SHR-001, REQ-SHR-003)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await audioDraft(page, info);
    const [audio] = await me.stories();
    await expect(page).toHaveURL(new RegExp(`draft=${audio.id}`));
    await follow(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    const reads = await holdReads(page, audio.id);
    await page.goBack();
    await reads.reached;
    await page.goForward();
    await expect(page).toHaveURL(/\/about$/);
    await follow(page, 'Share your story');
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'How would you like to share?',
      }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share$/);
    await page
      .locator('label')
      .filter({ hasText: 'Upload a video file' })
      .click();
    await page.getByRole('button', { name: 'Share my video' }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Upload my video' }).click();
    await step(page, 'Upload your video');
    reads.release();
    await page.getByLabel('Title').fill('Twenty years of searching');
    const titles = async () =>
      (await me.stories()).map((s) => [s.primaryFormat, s.title]).sort();
    await expect.poll(titles).toEqual([
      ['audio', 'My testimony, spoken'],
      ['video', 'Twenty years of searching'],
    ]);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(page).not.toHaveURL(new RegExp(audio.id));
  });

  test('another file replaces the first, dropped onto the page (REQ-SHR-051)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page, 'Audio');
    await expect(page.getByText(/MP3, M4A or WAV, up to 500 MB/)).toBeVisible();
    await page.getByLabel('Title').fill('My testimony, spoken');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('first.mp3')));
    await expect(page.getByText(/^Uploaded: first\.mp3/)).toBeVisible();
    // Drag and drop the second one.
    const dropped = await page.evaluateHandle(() => {
      const t = new DataTransfer();
      t.items.add(
        new File([new Uint8Array(1024)], 'second.m4a', { type: 'audio/mp4' }),
      );
      return t;
    });
    await page.dispatchEvent('[data-upload-phase] [data-drop-zone]', 'drop', {
      dataTransfer: dropped,
    });
    await expect(page.getByText(/^Uploaded: second\.m4a/)).toBeVisible();
    const { videos } = await me.uploads();
    expect(videos.map((v) => ({ deleted: v.deleted, done: v.done }))).toEqual([
      { deleted: true, done: true },
      { deleted: false, done: true },
    ]);
    expect((await me.stories())[0].media).toHaveLength(1);
  });

  test('a file that isn’t all there is refused before anything is asked for (REQ-SHR-184)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    // A file the browser can't read, as one still in the cloud: a stand-in, as a test has none.
    await unreadable(page, 'cloud.mp4');
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const good = topBoxes(readFileSync(FASTSTART));
    const whole = Buffer.concat(good.map((b) => b.bytes));
    const withoutIndex = good.filter((b) => b.type !== 'moov');
    for (const [name, buffer] of [
      ['cut.mp4', whole.subarray(0, whole.length - 200)],
      ['no-index.mp4', Buffer.concat(withoutIndex.map((b) => b.bytes))],
      ['empty.mp4', Buffer.alloc(0)],
      ['empty.webm', Buffer.alloc(0)],
      ['cloud.mp4', whole],
    ] as const) {
      await page
        .getByLabel('Choose a file')
        .setInputFiles({ name, mimeType: 'video/mp4', buffer });
      await expect(alert(page, INCOMPLETE), name).toBeVisible();
      await expect(phase(page)).toHaveAttribute('data-upload-phase', 'idle');
      // Another refusal in between, so each file's own words are seen.
      await page.getByLabel('Choose a file').setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('words'),
      });
      await expect(
        alert(page, 'Choose an MP4, MOV or WebM file'),
      ).toBeVisible();
    }
    expect(await me.uploads()).toMatchObject({ requests: 0, videos: [] });
  });

  test('a whole file uploads, wherever its index is and in fragments, and so does one there is doubt about (REQ-SHR-184)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const boxes = topBoxes(readFileSync(FASTSTART));
    const only = (type: string) => boxes.filter((b) => b.type === type);
    const rest = boxes.filter((b) => b.type !== 'moov');
    const whole = Buffer.concat(boxes.map((b) => b.bytes));
    const fragmented = readFileSync(join(__dirname, 'fixtures/fragmented.mp4'));
    expect(topBoxes(fragmented).map((b) => b.type)).toContain('moof');
    const files = [
      [
        'index-last.mp4',
        Buffer.concat([...rest, ...only('moov')].map((b) => b.bytes)),
      ],
      ['fragmented.mp4', fragmented],
      // Stray bytes after the last box, and a file that isn't made of boxes.
      ['stray.mp4', Buffer.concat([whole, Buffer.alloc(64, 0x55)])],
      ['other.mp4', Buffer.alloc(2048, 7)],
    ] as const;
    for (const [i, [name, buffer]] of files.entries()) {
      await page
        .getByLabel(i ? 'Choose another file' : 'Choose a file')
        .setInputFiles({ name, mimeType: 'video/mp4', buffer });
      await expect(page.getByText(`Uploaded: ${name}`)).toBeVisible();
    }
    expect((await me.uploads()).requests).toBe(files.length);
  });

  test('a file the page can’t read in time goes on with what is known, and is never sent before its location is taken off (REQ-SHR-186, REQ-SHR-117)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await page.clock.install();
    // No read of the file answers until the session says so.
    await page.addInitScript(() => {
      const slice = File.prototype.slice;
      File.prototype.slice = function (...args) {
        const part = slice.apply(this, args);
        if (this.name === 'slow.mp4' && !sessionStorage.getItem('readable')) {
          part.arrayBuffer = () => {
            document.documentElement.dataset.slowRead = '';
            return new Promise(() => undefined);
          };
        }
        return part;
      };
    });
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const asked = page.waitForRequest(
      (r) => r.url().endsWith('/upload-url') && r.method() === 'POST',
    );
    // This browser can't tell its length, so the page needs the header too.
    await page.getByLabel('Choose a file').setInputFiles({
      name: 'slow.mp4',
      mimeType: 'video/mp4',
      buffer: unplayable(readFileSync(FASTSTART), 61),
    });
    await expect(page.locator('html[data-slow-read]')).toBeAttached();
    await expect(phase(page)).toHaveAttribute('data-upload-phase', 'checking');
    await page.clock.fastForward(10_000);
    // Its length stays unknown: the video host judges it.
    expect((await asked).postDataJSON()).not.toHaveProperty('durationSeconds');

    // Its location can't be taken off either: it stops there, with nothing sent.
    await expect.poll(async () => (await me.uploads()).requests).toBe(1);
    await expect
      .poll(async () => {
        await page.clock.fastForward(30_000);
        return phase(page).getAttribute('data-upload-phase');
      })
      .toBe('failed');
    await page.evaluate(() => sessionStorage.setItem('readable', 'yes'));
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Uploaded: slow.mp4')).toBeVisible();
  });

  // The length from the file's own header, when this browser can't read the file.
  for (const [format, fixture, name, noun] of [
    ['Video', 'faststart.mp4', 'long.mp4', 'video'],
    ['Video', 'phone.mov', 'long.mov', 'video'],
    ['Audio', 'voice.m4a', 'long.m4a', 'audio file'],
  ] as const) {
    test(`${name}: a file this browser can’t read has its length checked, and declared, from its header (REQ-SHR-180)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request);
      const file = (seconds: number) => ({
        name,
        mimeType: '',
        buffer: unplayable(
          readFileSync(join(__dirname, '../src/lib/fixtures', fixture)),
          seconds,
        ),
      });
      await toUpload(page, format);
      await page.getByLabel('Title').fill('A long one');
      await page.getByLabel('Choose a file').setInputFiles(file(1201));
      await expect(
        alert(
          page,
          `That ${noun} is 20 minutes 1 seconds long. The most you can upload is 15 minutes: please choose a shorter one.`,
        ),
      ).toBeVisible();
      expect((await me.uploads()).requests).toBe(0);
      const asked = page.waitForRequest(
        (r) => r.url().endsWith('/upload-url') && r.method() === 'POST',
      );
      await page.getByLabel('Choose a file').setInputFiles(file(61));
      expect((await asked).postDataJSON()).toMatchObject({
        durationSeconds: 61,
      });
      await expect(page.getByText(`Uploaded: ${name}`)).toBeVisible();
    });
  }

  for (const [format, limit, name, kinds] of [
    ['Video', 'videoMaxBytes', 'big.mp4', 'MP4, MOV or WebM'],
    ['Audio', 'audioMaxBytes', 'big.mp3', 'MP3, M4A or WAV'],
  ] as const) {
    test(`${format}: a file over the limit, chosen or dropped, is refused before anything is asked for or uploaded (REQ-SHR-188)`, async ({
      page,
      request,
    }, info) => {
      const me = await person(page, request, { [limit]: 100_000 });
      await toUpload(page, format);
      await expect(page.getByText(/up to 98 KB/)).toBeVisible();
      await page.getByLabel('Title').fill('A big one');
      const tooBig = alert(page, 'The most you can upload is 98 KB');
      await page
        .getByLabel('Choose a file')
        .setInputFiles(clip(info.outputPath(name), 100_001));
      await expect(tooBig).toBeVisible();
      // A file of another kind is refused too.
      await page.getByLabel('Choose a file').setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('words'),
      });
      await expect(alert(page, `Choose an ${kinds} file`)).toBeVisible();
      // Dropped onto the page.
      const dropped = await page.evaluateHandle((name) => {
        const t = new DataTransfer();
        t.items.add(new File([new Uint8Array(100_001)], name));
        return t;
      }, name);
      await page.dispatchEvent('[data-upload-phase] [data-drop-zone]', 'drop', {
        dataTransfer: dropped,
      });
      await expect(tooBig).toBeVisible();
      expect(await me.uploads()).toMatchObject({ requests: 0, videos: [] });
    });
  }

  test('a stopped upload’s file chosen again after the limit went down is refused, and nothing more is sent (REQ-SHR-188, REQ-SHR-042)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    await me.tus({ hold: true });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByRole('progressbar')).toBeVisible();
    await expect(page).toHaveURL(/\/share\?draft=/);
    await me.settings({ videoMaxBytes: 100_000 });
    await page.reload();
    await expect(
      page.getByText(/didn’t finish\. Choose the same file again/),
    ).toBeVisible();
    await me.tus({ hold: false });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(alert(page, 'The most you can upload is 98 KB')).toBeVisible();
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length, videos[0].received]).toEqual([1, 1, 0]);
  });

  test('a story whose file is over the limit when it is sent stays a draft, says so and leads back to the upload (REQ-SHR-188)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Hope', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await me.settings({ videoMaxBytes: 100_000 });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    const refused = alert(page, 'Your video is bigger than we can take now.');
    await expect(refused).toBeVisible();
    expect((await me.stories())[0].status).toBe('editing');
    await refused.getByRole('button', { name: 'Go to your upload' }).click();
    await step(page, 'Upload your video');
  });

  test('after a reload, choosing the same file carries on with the same video (REQ-SHR-049, REQ-SHR-054)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    await me.tus({ hold: true });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByRole('progressbar')).toBeVisible();
    await expect(page).toHaveURL(/\/share\?draft=/);
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(
      page.getByText(/didn’t finish\. Choose the same file again/),
    ).toBeVisible();
    await me.tus({ hold: false });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length, videos[0].done]).toEqual([1, 1, true]);
  });

  test('an upload request whose answer is lost carries on when the file is chosen again, with the same video (Codex #133, 2)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    // The first request reaches api-user, which makes the video and moves the draft on a
    // version; its answer never arrives.
    let dropped = false;
    await page.route(
      `${STUB_USER_URL}/v1/stories/*/upload-url`,
      async (route) => {
        if (dropped) return route.fallback();
        dropped = true;
        await route.fetch();
        return route.abort('connectionreset');
      },
    );
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();
    expect((await me.uploads()).videos).toHaveLength(1);

    // Choosing it again sends the same request (same key, version and body): the same video.
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length, videos[0].done]).toEqual([2, 1, true]);
    // And the draft carries on at the version that request made: the next edit saves.
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByLabel(/Your story/).fill('Saved after the replay');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    expect(await me.stories()).toMatchObject([
      { body: 'Saved after the replay', media: [{}] },
    ]);
  });

  test('a replacement whose upload request’s answer is lost leaves no tick and no old name on “Review and submit” (Codex, PR 228 round 4; REQ-SHR-112)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('first.mp4')));
    await expect(page.getByText(/^Uploaded: first\.mp4/)).toBeVisible();
    // The replacement's request reaches api-user, which makes its video in place of the first;
    // its answer never arrives.
    await page.route(
      `${STUB_USER_URL}/v1/stories/*/upload-url`,
      async (route) => {
        await route.fetch();
        return route.abort('connectionreset');
      },
    );
    await page
      .getByLabel('Choose another file')
      .setInputFiles(clip(info.outputPath('second.mp4')));
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();
    expect((await me.uploads()).videos).toMatchObject([
      { deleted: true, done: true },
      { deleted: false, done: false },
    ]);

    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(page.getByText('first.mp4')).toHaveCount(0);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Hope', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await expect(page.locator('[data-not-attached]')).toContainText(
      'Your video may not have finished uploading. We’ll check when you submit.',
    );
    await expect(page.locator('[data-attached]')).toHaveCount(0);
    await expect(page.getByText('first.mp4')).toHaveCount(0);
  });

  test('an upload request answered without its link counts as no answer: the same file carries on with the same video (Codex #133 rounds 2 and 3)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    // api-user makes the video and moves the draft on, but the browser gets an empty success,
    // one with an empty object, then the link without each of Bunny's four headers in turn.
    const empty: (string | ((h: Record<string, string>) => void))[] = [
      '',
      '{}',
      ...[
        'AuthorizationSignature',
        'AuthorizationExpire',
        'VideoId',
        'LibraryId',
      ].map((name) => (h: Record<string, string>) => delete h[name]),
    ];
    const tries = empty.length;
    await page.route(
      `${STUB_USER_URL}/v1/stories/*/upload-url`,
      async (route) => {
        const answer = empty.shift();
        if (answer === undefined) return route.fallback();
        const res = await route.fetch();
        if (typeof answer === 'string') {
          return route.fulfill({ response: res, body: answer });
        }
        const json = await res.json();
        answer(json.headers);
        return route.fulfill({ response: res, json });
      },
    );
    // The alert stays up from one try to the next, so each try waits for its own answer and
    // for the panel to settle after it, never for the alert alone: otherwise the next file is
    // chosen while this one is still being read, and the tries overlap.
    for (let i = 0; i < tries; i++) {
      const answered = page.waitForResponse(
        (r) =>
          r.url().endsWith('/upload-url') && r.request().method() === 'POST',
      );
      await page.getByLabel('Choose a file').setInputFiles(path);
      await answered;
      await expect(phase(page)).toHaveAttribute('data-upload-phase', 'idle');
      await expect(
        alert(page, 'Something went wrong. Please try again later.'),
      ).toBeVisible();
      expect((await me.uploads()).requests).toBe(i + 1);
    }
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length, videos[0].done]).toEqual([
      tries + 1,
      1,
      true,
    ]);
  });

  // The link's hour is our server's: what the device's clock is set to says nothing about it. Set
  // slow, a link that had run out was used again, and Bunny refused it; set fast, a good one was
  // asked for again.
  for (const [clock, hours] of [
    ['slow', -2],
    ['fast', 2],
  ] as const) {
    test(`on a device whose clock is 2 hours ${clock}, a stopped upload carries on with its link while that lasts, then with a new one (REQ-SHR-054)`, async ({
      page,
      request,
    }, info) => {
      const me = await person(page, request);
      await page.clock.install({ time: Date.now() + hours * 3600_000 });
      await toUpload(page);
      await page.getByLabel('Title').fill('My video');
      const path = clip(info.outputPath('clip.mp4'));
      const links: unknown[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/upload-url'))
          links.push(r.postDataJSON().resume ?? false);
      });
      // Each try waits for the panel to settle after its own refusal, never for the alert alone.
      const stops = async () => {
        await me.tus({ fail: 1 });
        const refused = page.waitForResponse((r) => r.status() === 403);
        await page.getByLabel('Choose a file').setInputFiles(path);
        await refused;
        await expect(phase(page)).toHaveAttribute(
          'data-upload-phase',
          'failed',
        );
        await expect(alert(page, 'The upload stopped')).toBeVisible();
      };
      await stops();
      await stops();
      expect(links).toEqual([false]);

      // 9 h 56 min on, the 10-hour link is about to run out (MA4 D).
      await page.clock.fastForward('09:56:00');
      await page.getByLabel('Choose a file').setInputFiles(path);
      await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
      expect(links).toEqual([false, true]);
      expect((await me.uploads()).videos).toMatchObject([{ done: true }]);
    });
  }

  // Bunny drops an unfinished upload once the link it began with ends, and only then (tested at
  // Bunny on 29 December 2026); the stand-in does the same by its clock, moved on with the page's.
  test('an upload stopped for 2 hours carries on from where it was, with its own link (REQ-SHR-049, REQ-SHR-054)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await page.clock.install();
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    const links: unknown[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/upload-url'))
        links.push(r.postDataJSON().resume ?? false);
    });
    const offsets: number[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/tusupload/'))
        offsets.push(Number(r.headers()['upload-offset']));
    });
    // 100,000 bytes arrive before it stops.
    await me.tus({ fail: 1, partial: 100_000 });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(phase(page)).toHaveAttribute('data-upload-phase', 'failed');
    expect((await me.uploads()).videos).toMatchObject([{ received: 100_000 }]);

    await page.clock.fastForward('02:00:00');
    await me.tus({ aheadMs: 2 * 3600_000 });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    await expect(page.getByText(/sent again from the beginning/)).toHaveCount(
      0,
    );
    expect(links).toEqual([false]);
    // Only the rest was sent.
    expect(offsets).toEqual([0, 100_000]);
    const { videos } = await me.uploads();
    expect(videos).toMatchObject([{ done: true, creations: 1 }]);
    expect(videos[0].received).toBe(videos[0].length);
  });

  test('an upload stopped until its first link ended starts again from the beginning with a new link, and says so (REQ-SHR-049, REQ-SHR-175)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await page.clock.install();
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    const links: unknown[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/upload-url'))
        links.push(r.postDataJSON().resume ?? false);
    });
    const offsets: number[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/tusupload/'))
        offsets.push(Number(r.headers()['upload-offset']));
    });
    // 100,000 bytes arrive before it stops.
    await me.tus({ fail: 1, partial: 100_000 });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(phase(page)).toHaveAttribute('data-upload-phase', 'failed');
    expect((await me.uploads()).videos).toMatchObject([{ received: 100_000 }]);

    // Just past the first link's 10 hours: Bunny has dropped what arrived.
    await page.clock.fastForward('10:01:00');
    await me.tus({ aheadMs: (10 * 60 + 1) * 60_000 });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    await expect(
      page.getByText(
        'Your upload stopped for too long, so your video is being sent again from the beginning.',
      ),
    ).toBeVisible();
    expect(links).toEqual([false, true]);
    expect(offsets).toEqual([0, 0]);
    const { videos } = await me.uploads();
    // The same video, sent whole a second time.
    expect(videos).toMatchObject([{ done: true, creations: 2 }]);
    expect(videos[0].received).toBe(videos[0].length);
  });

  test('leaving the step while the upload link is on its way starts no upload, and a late “nothing to resume” asks for no new video (Codex #133 rounds 3 and 4)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    const path = clip(info.outputPath('clip.mp4'));
    let creations = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/tusupload')) creations++;
    });
    // Each held answer waits until its request has arrived and the person has pressed Back.
    let arrived!: () => void;
    let release!: () => void;
    let calls = 0;
    const hold = () => {
      const arrival = new Promise<void>((r) => (arrived = r));
      const held = new Promise<void>((r) => (release = r));
      return { arrival, held };
    };
    let now = hold();
    await page.route(
      `${STUB_USER_URL}/v1/stories/*/upload-url`,
      async (route) => {
        calls++;
        const { held } = now;
        if (calls === 1) {
          // The first request for a link.
          arrived();
          const res = await route.fetch();
          await held;
          return route.fulfill({ response: res });
        }
        if (calls === 2) {
          // Its replay: a link about to run out, so the next choice asks to resume.
          const res = await route.fetch();
          const json = await res.json();
          json.expiresAt = new Date(Date.now() + 60_000).toISOString();
          return route.fulfill({ response: res, json });
        }
        if (calls === 3) {
          // The resume, answered (after Back) as if the video had finished elsewhere.
          arrived();
          await held;
          return route.fulfill({
            status: 409,
            contentType: 'application/problem+json',
            json: {
              type: 'about:blank',
              title: 'Conflict',
              status: 409,
              code: 'nothing_to_resume',
            },
          });
        }
        return route.fallback();
      },
    );
    const leaveWhileHeld = async () => {
      await page.getByLabel('Choose a file').setInputFiles(path);
      await now.arrival;
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'Prepare your story');
      const answered = page.waitForResponse(/\/upload-url$/);
      release();
      await answered;
      await page.getByRole('button', { name: 'Upload my video' }).click();
      await step(page, 'Upload your video');
    };
    await leaveWhileHeld();
    expect(creations).toBe(0);

    // Coming back, the same file goes up with the same video; this time the upload stops.
    await me.tus({ fail: 1 });
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(alert(page, 'The upload stopped')).toBeVisible();

    // Choosing it again asks to resume; Back, then the late “nothing to resume”.
    now = hold();
    await leaveWhileHeld();

    // No new video was asked for: the same one carries on and finishes.
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    const { videos } = await me.uploads();
    expect(videos.map((v) => ({ deleted: v.deleted, done: v.done }))).toEqual([
      { deleted: false, done: true },
    ]);
  });

  test('a version moved on only by a background write: the upload request is asked again and goes ahead without asking (KC-24)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await expect(page).toHaveURL(/\/share\?draft=/);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    const [story] = await me.stories();
    await me.processed(story.id);
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Reload to see the latest' }),
    ).toHaveCount(0);
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length]).toEqual([2, 1]);
  });

  test('a draft changed in another tab: the upload request asks to reload and nothing more is asked for (REQ-SAV-001)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await expect(page).toHaveURL(/\/share\?draft=/);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, {
      body: 'From the other tab',
    });
    await page
      .getByLabel('Choose a file')
      .setInputFiles(clip(info.outputPath('clip.mp4')));
    await expect(
      page.getByRole('alert').filter({
        hasText:
          'This story was changed in another tab or window. Reload to see the latest version.',
      }),
    ).toBeVisible();
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length]).toEqual([1, 0]);
  });

  test('an upload request whose answer is lost, sent again after the consent changed, carries on with the same video once they agree', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request);
    await toUpload(page);
    await page.getByLabel('Title').fill('My video');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    const path = clip(info.outputPath('clip.mp4'));
    // The first request makes the video at api-user; its answer never arrives.
    let dropped = false;
    await page.route(
      `${STUB_USER_URL}/v1/stories/*/upload-url`,
      async (route) => {
        if (dropped) return route.fallback();
        dropped = true;
        await route.fetch();
        return route.abort('connectionreset');
      },
    );
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();
    await me.agreements({ testimony: 1 });
    // Its replay is refused until they agree (a 403 that doesn't mean nothing was made).
    await page.getByLabel('Choose a file').setInputFiles(path);
    await step(page, 'Our testimony consent has changed');
    await page
      .locator('label')
      .filter({ hasText: /I agree to version 3 of the testimony consent/ })
      .click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
    // The lost request, the refused replay, the replay after agreeing: one video, all of it.
    const { requests, videos } = await me.uploads();
    expect([requests, videos.length, videos[0].done]).toEqual([3, 1, true]);
  });

  // Plan 4e: a newer testimony consent or terms of use saved while the person was on the page
  // makes api-user refuse the upload request (403). The same agree-again screen a refused save
  // opens (Joel, 2026-11-01, option B), and the upload carries on once they agree.
  const AGAIN = [
    {
      code: 'testimony_consent_required',
      older: { testimony: 1 },
      heading: 'Our testimony consent has changed',
      box: /I agree to version 3 of the testimony consent/,
      agreed: { document: 'testimony-consent', version: 3 },
      text: 'testimony consent',
    },
    {
      code: 'terms_agreement_required',
      older: { terms: 1 },
      heading: 'Our terms of use have changed',
      box: /I agree to version 2 of the terms of use/,
      agreed: { document: 'terms-of-use', version: 2 },
      text: 'terms of use',
    },
  ] as const;

  for (const again of AGAIN) {
    test(`an upload refused with ${again.code} opens the agree-again screen, and agreeing carries the upload on (REQ-CON-025)`, async ({
      page,
      request,
    }, info) => {
      const me = await person(page, request);
      await toUpload(page);
      await page.getByLabel('Title').fill('My video');
      await expect(page.locator('[data-save-state]')).toHaveAttribute(
        'data-save-state',
        'saved',
      );
      await me.agreements(again.older);
      await page
        .getByLabel('Choose a file')
        .setInputFiles(clip(info.outputPath('clip.mp4')));
      await step(page, again.heading);
      await page.getByText(/^Read the .* \(version \d+\)$/).click();
      await page
        .getByRole('switch', { name: /^Show what changed since/ })
        .click();
      await expect(page.locator('[data-redline] ins').first()).toBeVisible();
      await page.locator('label').filter({ hasText: again.box }).click();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await step(page, 'Upload your video');
      await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
      await expect(page.getByLabel('Title')).toHaveValue('My video');
      expect(await me.agreed()).toEqual([
        { document: 'testimony-consent', version: 3 },
        again.agreed,
      ]);
      const { requests, videos } = await me.uploads();
      // The refused request, then the one after agreeing: one video, all of it.
      expect([requests, videos.length, videos[0].done]).toEqual([2, 1, true]);
    });

    // One variant is enough: not agreeing to the terms of use takes the same path.
    if (again.code !== 'testimony_consent_required') continue;
    test(`not agreeing to the ${again.text} for an upload leaves the panel with the reason and a way to try again`, async ({
      page,
      request,
    }, info) => {
      const me = await person(page, request);
      await toUpload(page);
      await page.getByLabel('Title').fill('My video');
      await expect(page.locator('[data-save-state]')).toHaveAttribute(
        'data-save-state',
        'saved',
      );
      await me.agreements(again.older);
      await page
        .getByLabel('Choose a file')
        .setInputFiles(clip(info.outputPath('clip.mp4')));
      await step(page, again.heading);
      await page.getByRole('button', { name: 'Back' }).click();
      await step(page, 'Upload your video');
      await expect(
        alert(page, `please agree to the latest ${again.text}`),
      ).toBeVisible();
      expect((await me.uploads()).videos).toEqual([]);
      // Only the testimony consent agreed before the story began.
      expect(await me.agreed()).toHaveLength(1);
      // Trying again asks again; agreeing then carries the upload on.
      await page.getByRole('button', { name: 'Try again' }).click();
      await step(page, again.heading);
      await page.locator('label').filter({ hasText: again.box }).click();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
      expect((await me.uploads()).videos).toMatchObject([{ done: true }]);
    });
  }
});
