import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectTarget,
  shots,
} from './helpers';
import { fromPrepare, giveTitle } from './recorder';
import { STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// The person's own preview and the share flow's clickable steps (M3 plan PR 2, part 1b; Joel,
// 2026-11-10), on the signed-in server against the stub api-user (stub-api-user.mjs, checked
// against api-user.yaml in contract.e2e.ts). The stub signs a seeded story's own player link on
// GetStory once its file is processed (`processing: 'ready'`), as api-user does; the real signing
// rules (an hour, owner only, none while processing) are
// apps/api-user/integration/owner-preview.int-spec.ts. Each test is its own person.

const SHARE = `${WEB_SIGNED_IN_URL}/share`;
const TEXT =
  'I was lost for years, and I did not think anyone could reach me. '.repeat(5);
const VIDEO_ID = '00000000-0000-4000-8000-0000000000aa';

async function person(
  page: Page,
  request: APIRequestContext,
  seed: Record<string, unknown> = {},
) {
  const id = randomUUID().replace(/-/g, '');
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: seed,
  });
  expect(res.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  return {
    /** What the TUS server does with the next PATCHes. */
    tus: async (set: { hold?: boolean }) =>
      expect(
        (
          await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}/tus`, {
            data: set,
          })
        ).status(),
      ).toBe(204),
  };
}

/** A video draft ready to send, its file at Bunny; `ready`: Bunny has processed it. */
const videoDraft = (ready: boolean, over: Record<string, unknown> = {}) => ({
  testimony: 3,
  stories: [
    {
      id: 'v1',
      title: 'My video',
      primaryFormat: 'video',
      body: 'How I found hope',
      bylineName: 'Ann',
      themeIds: ['healing'],
      videoId: VIDEO_ID,
      uploaded: true,
      ...(ready ? { processing: 'ready' } : {}),
      ...over,
    },
  ],
});

/** A video story sent for review, processed and transcribed. */
const transcribed = (over: Record<string, unknown> = {}) =>
  videoDraft(true, {
    status: 'pending',
    submittedAt: '2026-06-01T10:00:00.000Z',
    transcript: [
      { startMs: 0, text: 'The first paragraph of a made-up transcript.' },
      { startMs: 5200, text: 'The second paragraph, said by nobody.' },
    ],
    ...over,
  });
const PREVIEW = `${WEB_SIGNED_IN_URL}/account/stories/v1/preview`;
const transcriptButton = (page: Page) =>
  page.getByRole('button', { name: 'Transcript', exact: true });
const transcriptPanel = (page: Page) => page.locator('[data-transcript]');

const step = (page: Page, name: string) =>
  expect(
    page.getByRole('heading', { level: 2, name, exact: true }),
  ).toBeFocused();
/** The step showing when the page opens (its heading takes focus only once the person moves). */
const shown = (page: Page, name: string) =>
  expect(
    page.getByRole('heading', { level: 2, name, exact: true }),
  ).toBeVisible();
const steps = (page: Page) => page.getByRole('navigation', { name: 'Steps' });
const stepButton = (page: Page, name: RegExp) =>
  steps(page).getByRole('button', { name });
/** The page's alert saying this (Next.js keeps an empty route announcer alert too). */
const alert = (page: Page, text: string) =>
  page.getByRole('alert').filter({ hasText: text });
/** A resumed video draft's upload step, once it knows the draft has its file. */
const hasItsFile = (page: Page) =>
  expect(
    page.getByText(/^This story already has an? (video|audio file)\./),
  ).toBeVisible();
/** A PNG of that size, drawn in the page. */
async function drawn(page: Page, width: number, height: number) {
  const bytes = await page.evaluate(
    async ([w, h]) => {
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
      ctx.fillStyle = '#4e9ba0';
      ctx.fillRect(0, 0, w, h);
      const blob = await c.convertToBlob({ type: 'image/png' });
      return [...new Uint8Array(await blob.arrayBuffer())];
    },
    [width, height],
  );
  return Buffer.from(bytes);
}
const preview = (page: Page) =>
  page.getByRole('link', { name: /See your story preview/ });

test('the preview of a story not allowed on social media says so, with the latest words; a draft says nothing (REQ-SHR-205)', async ({
  page,
  request,
}, info) => {
  test.skip(!BEHAVIOUR_DEVICES.includes(info.project.name), 'behaviour');
  const choice = page.locator('[data-sharing-choice]');
  await person(page, request, transcribed());
  await page.goto(PREVIEW);
  await expect(choice).toContainText(
    'You haven’t allowed us to share this story on social media.',
  );
  await choice.getByText('Read the sharing consent (version 1)').click();
  await expect(choice.locator('[data-legal-text]')).toContainText('WhatsApp');

  await person(page, request, videoDraft(true));
  await page.goto(PREVIEW);
  await expect(page.locator('[data-preview-banner]')).toBeVisible();
  await expect(choice).toHaveCount(0);
});

test.describe('the preview page fits every screen', () => {
  test('with the social media sharing consent open: the version agreed to (REQ-SHR-205)', async ({
    page,
    request,
  }) => {
    await person(
      page,
      request,
      transcribed({
        socialMediaSharingConsent: {
          version: 0,
          agreedAt: '2026-06-01T10:00:00.000Z',
        },
      }),
    );
    await page.goto(PREVIEW);
    const choice = page.locator('[data-sharing-choice]');
    await expect(choice).toContainText(
      'You allowed us to share this story on social media on 1 Jun 2026.',
    );
    await choice.getByText('Read what you agreed to (version 0)').click();
    // Version 0, not the latest: only version 1 names WhatsApp.
    const text = choice.getByRole('region', {
      name: 'The social media sharing consent, version 0',
    });
    await expect(text).toContainText('YouTube, Instagram, TikTok and Facebook');
    await expect(text).not.toContainText('WhatsApp');
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
  });

  for (const ready of [true, false]) {
    test(`with the video ${ready ? 'ready' : 'still with Bunny'}, with 44 px targets`, async ({
      page,
      request,
    }, info) => {
      await person(page, request, videoDraft(ready));
      await page.goto(`${WEB_SIGNED_IN_URL}/account/stories/v1/preview`);
      await expect(page.locator('[data-preview-banner]')).toBeVisible();
      await expect(
        ready
          ? page.locator('iframe[title="Video: My video"]')
          : page.locator('[data-preview-later]'),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(
        page,
        info.project.name,
        'light',
        `own-preview-${ready ? 'ready' : 'later'}`,
        { signedIn: true },
      );
    });
  }

  test('with a transcript, its button opens the panel beside the player on wide screens and under it on phones (REQ-TRN-026)', async ({
    page,
    request,
  }, info) => {
    await person(page, request, transcribed());
    await page.goto(PREVIEW);
    const button = transcriptButton(page);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(transcriptPanel(page)).toBeHidden();
    await expectNoHorizontalOverflow(page);

    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(transcriptPanel(page)).toBeVisible();
    const player = await page.locator('[data-player]').boundingBox();
    const opened = await transcriptPanel(page).boundingBox();
    if (!player || !opened) throw new Error('not shown');
    if ((page.viewportSize()?.width ?? 0) >= 1024) {
      expect(opened.x).toBeGreaterThanOrEqual(player.x + player.width);
    } else {
      expect(opened.y).toBeGreaterThanOrEqual(player.y + player.height);
    }
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
    await shots(page, info.project.name, 'light', 'own-preview-transcript', {
      signedIn: true,
    });
  });
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'behaviour runs on one phone and one desktop',
    );
  });

  test('the review step plays my own video once Bunny has it, and links to the preview (REQ-SHR-012)', async ({
    page,
    request,
  }) => {
    await person(page, request, videoDraft(true));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    const player = page.locator('[data-own-player] iframe');
    await expect(player).toHaveAttribute('title', 'Video: My video');
    await expect(player).toHaveAttribute(
      'src',
      new RegExp(
        `/embed/1/${VIDEO_ID}\\?token=stub&expires=\\d+&autoplay=false`,
      ),
    );
    await expect(page.locator('[data-preview-later]')).toHaveCount(0);
    await expect(preview(page)).toHaveAttribute(
      'href',
      '/account/stories/v1/preview',
    );
    await expect(preview(page)).toHaveAttribute('target', '_blank');
  });

  test('in a new tab the video is confirmed as attached without its name, and the preview is a clear button that opens it (Joel, 2026-11-14; REQ-SHR-016, REQ-SHR-110, REQ-SHR-111)', async ({
    page,
    request,
  }) => {
    // Opened fresh, as a new tab would be: this tab never knew the file's name.
    await person(page, request, videoDraft(true));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    const attached = page.locator('[data-attached]');
    await expect(attached).toHaveText('Video attached');
    await expect(attached.locator('svg')).toBeVisible();

    // A button-styled link, plainly saying it opens a new tab; full width on phones.
    const button = preview(page);
    await expect(button).toContainText('Opens in a new tab');
    await expect(button.locator('svg')).toBeVisible();
    await expectTarget(page, button);
    const width = page.viewportSize()?.width ?? 0;
    if (width < 640) {
      const [own, form] = await Promise.all([
        button.boundingBox(),
        page.locator('form').filter({ has: button }).boundingBox(),
      ]);
      expect(Math.round(own?.width ?? 0)).toBe(Math.round(form?.width ?? -1));
    }
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);

    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      button.click(),
    ]);
    await expect(tab).toHaveURL(/\/account\/stories\/v1\/preview$/);
    await expect(tab.locator('[data-preview-banner]')).toContainText(
      'Only you can see this preview',
    );
  });

  test('in a new tab a video whose upload never finished isn’t shown as attached: it says so, with the way back to the upload (Codex, PR 228; REQ-SHR-112, REQ-SHR-113, REQ-SHR-114)', async ({
    page,
    request,
  }) => {
    // Its upload stopped in another tab: the file never arrived at Bunny.
    await person(page, request, videoDraft(false, { uploaded: false }));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    const notAttached = page.locator('[data-not-attached]');
    await expect(notAttached).toContainText(
      'Your video may not have finished uploading. We’ll check when you submit.',
    );
    await expect(page.locator('[data-attached]')).toHaveCount(0);
    await expectAllTargets(page);

    // Submit checks it, as before; the line's button goes back to the upload step.
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      alert(page, 'Your video hasn’t finished uploading yet.'),
    ).toBeVisible();
    await notAttached
      .getByRole('button', { name: 'Go to your upload' })
      .click();
    await step(page, 'Upload your video');
  });

  test('while Bunny still has the video: one line says it’s uploaded and its preview comes later, and the story can be sent anyway (RP-3, REQ-SHR-013, REQ-SHR-014)', async ({
    page,
    request,
  }) => {
    await person(
      page,
      request,
      videoDraft(false, { processing: 'processing' }),
    );
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    await expect(page.locator('[data-media-status="video"]')).toHaveText(
      'Uploaded. Its preview will be ready later.',
    );
    await expect(page.locator('[data-media-status] svg')).toBeVisible();
    await expect(page.locator('[data-preview-later]')).toHaveCount(0);
    await expect(page.locator('iframe')).toHaveCount(0);

    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
  });

  test('an audio story says the same for its recording (REQ-SHR-013)', async ({
    page,
    request,
  }) => {
    await person(
      page,
      request,
      videoDraft(false, {
        primaryFormat: 'audio',
        title: 'My voice',
        processing: 'processing',
      }),
    );
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your audio file');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    await expect(page.locator('[data-media-status="audio"]')).toHaveText(
      'Uploaded. Its preview will be ready later.',
    );
  });

  test('the preview page shows my story as others will, with no heart, share or related stories, to me only, and leads back to My submissions (REQ-SHR-017, REQ-PRO-046)', async ({
    page,
    request,
  }) => {
    await person(page, request, videoDraft(true));
    await page.goto(`${WEB_SIGNED_IN_URL}/my-submissions`);
    await page
      .locator('[data-submission]')
      .filter({ hasText: 'My video' })
      .getByRole('link', { name: 'Preview' })
      .click();
    await expect(page).toHaveURL(/\/account\/stories\/v1\/preview$/);
    await expect(page.locator('[data-preview-banner]')).toContainText(
      'Only you can see this preview',
    );
    const article = page.locator('article');
    await expect(
      article.getByRole('heading', { level: 1, name: 'My video' }),
    ).toBeVisible();
    await expect(article).toContainText('Not sent yet by Ann');
    await expect(
      article.locator('iframe[title="Video: My video"]'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^Favourite: / }),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Share' })).toHaveCount(0);
    await expect(page.getByLabel('Keep exploring')).toHaveCount(0);
    await expect(page.getByText('Does this resonate?')).toHaveCount(0);

    const back = page
      .getByRole('main')
      .getByRole('link', { name: 'Back to My submissions' });
    await expect(back).toHaveAttribute('href', '/my-submissions');

    // Someone else's story (not in this person's account): not available.
    await page.goto(`${WEB_SIGNED_IN_URL}/account/stories/not-mine/preview`);
    await expect(page.locator('[data-preview-gone]')).toContainText(
      'This story isn’t available.',
    );
    await back.click();
    await expect(page).toHaveURL(/\/my-submissions$/);
  });

  test('the preview’s transcript says it was made automatically, and a paragraph’s time plays the story from there (REQ-TRN-026)', async ({
    page,
    request,
  }) => {
    await person(page, request, transcribed());
    await page.goto(PREVIEW);
    await transcriptButton(page).click();
    await expect(transcriptPanel(page)).toContainText(
      'Made automatically from the video. It may contain mistakes.',
    );
    await expect(transcriptPanel(page)).toContainText(
      'The second paragraph, said by nobody.',
    );
    await page.getByRole('button', { name: 'Play from 0:05' }).click();
    // Shaded once the player has started there.
    await expect(
      transcriptPanel(page).locator('li[aria-current="true"]'),
    ).toContainText('The second paragraph');
  });

  test('with no transcript the preview has no button and shows the story as before; one that arrives later shows on a reload (REQ-TRN-026)', async ({
    page,
    request,
  }) => {
    let arrived = false;
    await page.route('**/v1/account/stories/v1', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      return route.fulfill({
        response,
        json: arrived ? json : { ...json, transcript: null },
      });
    });
    await person(page, request, transcribed());
    await page.goto(PREVIEW);
    await expect(page.locator('iframe[title="Video: My video"]')).toBeVisible();
    await expect(page.locator('article')).toContainText('Sent for review');
    await expect(transcriptButton(page)).toHaveCount(0);
    await expect(transcriptPanel(page)).toHaveCount(0);

    arrived = true;
    await page.reload();
    await expect(transcriptButton(page)).toBeVisible();
  });

  test('a transcript whose video can’t be played yet shows no button (REQ-TRN-026)', async ({
    page,
    request,
  }) => {
    await person(page, request, transcribed({ processing: 'processing' }));
    await page.goto(PREVIEW);
    await expect(page.locator('[data-preview-later]')).toBeVisible();
    await expect(transcriptButton(page)).toHaveCount(0);
    await expect(transcriptPanel(page)).toHaveCount(0);
  });

  test('the steps at the top go back at once, and forward only as far as the steps are complete (REQ-SHR-005, REQ-SHR-006, REQ-SHR-007)', async ({
    page,
    request,
  }) => {
    await person(page, request, { testimony: 3 });
    await page.goto(SHARE);
    // Nothing started: the later steps don't open yet.
    await shown(page, 'How would you like to share?');
    await stepButton(page, /^\d\. Details/).click();
    await shown(page, 'How would you like to share?');
    await expect(stepButton(page, /^1\. Choose/)).toHaveAttribute(
      'aria-current',
      'step',
    );

    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    // Forward past an empty Write step: it stops there, with Write's own message.
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Write your story');
    await expect(page.getByText('Give your story a title.')).toBeVisible();
    await expect(page.getByText('Write your story here.')).toBeVisible();

    await page.getByLabel('Title').fill('Found');
    await page.getByLabel('Your story').fill(TEXT);
    // Keyboard: the step is a button like any other.
    await stepButton(page, /^\d\. Review/).focus();
    await page.keyboard.press('Enter');
    // Details has no theme yet: it stops there and says the rule.
    await step(page, 'Add some details');
    await expect(alert(page, 'Choose 1–5 themes.')).toBeVisible();
    await expect(stepButton(page, /^\d\. Details/)).toHaveAttribute(
      'aria-current',
      'step',
    );

    // Back to any earlier step, nothing lost.
    await stepButton(page, /^3\. Write/).click();
    await step(page, 'Write your story');
    await expect(page.getByLabel('Your story')).toHaveValue(TEXT);
    await stepButton(page, /^\d\. Details/).click();
    await step(page, 'Add some details');
    await page.getByText('Healing', { exact: true }).click();
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    await expect(page.locator('#review-title')).toHaveText('Found');
    await stepButton(page, /^2\. Prepare/).click();
    await step(page, 'Prepare your story');
  });

  test('Back during an upload just goes back and stops it; forward waits for the file again (REQ-SHR-053, REQ-SHR-055)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request, { testimony: 3 });
    await page.goto(SHARE);
    await page
      .locator('label')
      .filter({ hasText: 'Upload a video file' })
      .click();
    await page.getByRole('button', { name: 'Share my video' }).click();
    await step(page, 'Prepare your story');
    await fromPrepare(page);
    await giveTitle(page, 'My video');
    await me.tus({ hold: true });
    const path = info.outputPath('clip.mp4');
    writeFileSync(path, Buffer.alloc(256 * 1024, 7));
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByRole('progressbar')).toBeVisible();

    // No question: the step changes and the upload's progress goes with it.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Give your story a title');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('progressbar')).toHaveCount(0);
    // No message either (the page's empty announcer region aside).
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(
      0,
    );

    // Forward stops at the upload step until the file is chosen again.
    await stepButton(page, /^\d\. Details/).click();
    await step(page, 'Upload your video');
    await expect(
      alert(page, 'Your video hasn’t finished uploading.'),
    ).toBeVisible();
    await expect(stepButton(page, /^4\. Upload/)).toHaveAttribute(
      'aria-current',
      'step',
    );
  });

  // A picture on the story whose file never arrived holds the Write or Upload step back even
  // when the person left that step and goes forward from an earlier one (Codex #212 rebase, 1).
  for (const format of ['written', 'audio'] as const) {
    const write =
      format === 'written' ? 'Write your story' : 'Upload your audio file';
    const label = format === 'written' ? /^3\. Write/ : /^4\. Upload/;
    test(`going back and then forward past ${format === 'written' ? 'Write' : 'Upload'} stops there while the story’s picture hasn’t finished uploading (REQ-SHR-055)`, async ({
      page,
      request,
    }) => {
      await person(page, request, {
        testimony: 3,
        stories: [
          {
            id: 'p1',
            title: 'Found',
            primaryFormat: format,
            body: format === 'written' ? TEXT : null,
            themeIds: ['healing'],
            ...(format === 'audio'
              ? { videoId: VIDEO_ID, uploaded: true }
              : {}),
            // Granted, but its file never reached the storage.
            image: {
              url: null,
              width: 900,
              height: 1200,
              path: 'stories/p1/picture.webp',
            },
          },
        ],
      });
      await page.goto(`${SHARE}?draft=p1`);
      await shown(page, write);
      await expect(page.getByText('didn’t finish uploading')).toBeVisible();
      await stepButton(page, /^\d\. Details/).click();
      await expect(alert(page, 'hasn’t been added yet')).toBeVisible();

      await stepButton(page, /^2\. Prepare/).click();
      await step(page, 'Prepare your story');
      // Forward from Prepare: the story still has that picture, so it stops at its step.
      await stepButton(page, /^\d\. Review/).click();
      await step(page, write);
      await expect(page.getByText('didn’t finish uploading')).toBeVisible();
      await expect(stepButton(page, label)).toHaveAttribute(
        'aria-current',
        'step',
      );
    });
  }

  test('a later step chosen at the top is dropped once the person changes step meanwhile, even back to the same one (Codex #212, round 3)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      stories: [
        {
          id: 'p3',
          title: 'Found',
          primaryFormat: 'written',
          body: TEXT,
          themeIds: ['healing'],
        },
      ],
    });
    await page.goto(`${SHARE}?draft=p3`);
    await shown(page, 'Write your story');
    await stepButton(page, /^2\. Prepare/).click();
    await step(page, 'Prepare your story');
    // The story read that a forward choice makes waits until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let arrived!: () => void;
    const reading = new Promise<void>((r) => (arrived = r));
    await page.route(
      `${STUB_USER_URL}/v1/account/stories/p3`,
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        arrived();
        await held;
        return route.fallback();
      },
    );
    await stepButton(page, /^\d\. Review/).click();
    await reading;
    // Meanwhile: on to Write and back to Prepare again.
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    release();
    // The old choice doesn't take them on to Review.
    await page.waitForLoadState('networkidle');
    await expect(stepButton(page, /^2\. Prepare/)).toHaveAttribute(
      'aria-current',
      'step',
    );
  });

  test('a picture chosen but never added goes with the step it was chosen on, so going forward again passes it', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      stories: [
        {
          id: 'p2',
          title: 'Found',
          primaryFormat: 'written',
          body: TEXT,
          themeIds: ['healing'],
        },
      ],
    });
    await page.goto(`${SHARE}?draft=p2`);
    await shown(page, 'Write your story');
    // Without a title the picture can't be added: it stays on this device only.
    await page.getByLabel('Title').fill('');
    await page.getByLabel('Choose a picture').setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: await drawn(page, 900, 1200),
    });
    await expect(
      alert(page, 'Write your title and your story first'),
    ).toBeVisible();
    await page.getByLabel('Title').fill('Found');
    await stepButton(page, /^2\. Prepare/).click();
    await step(page, 'Prepare your story');
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
  });

  test('a later step chosen while the story saves stays put if another file is chosen meanwhile (Codex #212, 1; REQ-SHR-008)', async ({
    page,
    request,
  }, info) => {
    const me = await person(page, request, videoDraft(false));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    // The story's next save waits until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let arrived!: () => void;
    const saving = new Promise<void>((r) => (arrived = r));
    await page.route(`${STUB_USER_URL}/v1/stories/v1`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      arrived();
      await held;
      return route.fallback();
    });
    await stepButton(page, /^\d\. Details/).click();
    await step(page, 'Add some details');
    await page.getByLabel('Your first name').fill('Anna');
    await stepButton(page, /^4\. Upload/).click();
    await step(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Details/).click();
    await saving;

    // While it saves, the person chooses another video: it starts, so Upload isn't complete.
    await me.tus({ hold: true });
    const path = info.outputPath('clip.mp4');
    writeFileSync(path, Buffer.alloc(256 * 1024, 7));
    await page.getByLabel('Choose a file').setInputFiles(path);
    await expect(page.getByText('Getting “clip.mp4” ready…')).toBeVisible();
    release();

    // The step chosen earlier doesn't take them away from it: Upload says to wait.
    await expect(
      alert(page, 'Your video hasn’t finished uploading.'),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Upload your video' }),
    ).toBeVisible();
    await expect(page.getByRole('progressbar')).toBeVisible();
  });

  test('a later step chosen before a new story’s first save goes on once that save makes the draft (Codex #212, round 2; REQ-SHR-008)', async ({
    page,
    request,
  }) => {
    await person(page, request, { testimony: 3 });
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    await stepButton(page, /^3\. Write/).click();
    await step(page, 'Write your story');
    // The save that creates the draft waits until the step is chosen.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let arrived!: () => void;
    const creating = new Promise<void>((r) => (arrived = r));
    await page.route(`${STUB_USER_URL}/v1/stories`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      arrived();
      await held;
      return route.fallback();
    });
    await page.getByLabel('Title').fill('Found');
    await page.getByLabel('Your story').fill(TEXT);
    await creating;
    // A change while it's created needs a second save, after the draft has its id.
    await page.getByLabel('Title').fill('Found again');
    await stepButton(page, /^\d\. Review/).click();
    release();

    // The draft now has its id: the click still counts, and stops at Details for its theme.
    await step(page, 'Add some details');
    await expect(alert(page, 'Choose 1–5 themes.')).toBeVisible();
  });

  test('“Save Draft and Exit” after a submission whose answer was lost says it was sent, if it was (Codex #212, 2; REQ-SHR-015)', async ({
    page,
    request,
  }) => {
    await person(page, request, videoDraft(false));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    // The submission reaches api-user and goes through; its answer never arrives (that once).
    await page.route(
      `${STUB_USER_URL}/v1/stories/v1/submit`,
      async (route) => {
        await route.fetch();
        return route.abort('connectionreset');
      },
      { times: 1 },
    );
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await step(page, 'Thank you for sharing your story');
    await expect(page).toHaveURL(/\/share/);
  });

  test('“Save Draft and Exit” while a submission is still being worked on sends that submission again, and says it was sent (Codex #212, round 2; REQ-SHR-015)', async ({
    page,
    request,
  }) => {
    await person(page, request, videoDraft(false));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    // The browser gives up on the submission while api-user is still working on it: it hasn't
    // committed yet, so the story still reads as a draft.
    const submits: { key: string | undefined }[] = [];
    let first!: { headers: Record<string, string>; body: string | null };
    await page.route(`${STUB_USER_URL}/v1/stories/v1/submit`, async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      submits.push({ key: req.headers()['idempotency-key'] });
      if (submits.length === 1) {
        first = { headers: req.headers(), body: req.postData() };
        return route.abort('timedout');
      }
      // Pressing Save Draft and Exit sends it again; meanwhile the first one commits, then this one
      // replays its answer.
      expect(
        (
          await request.post(req.url(), {
            headers: first.headers,
            data: first.body ?? undefined,
          })
        ).status(),
      ).toBe(200);
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await step(page, 'Thank you for sharing your story');
    await expect(page).toHaveURL(/\/share/);
    expect(submits).toHaveLength(2);
    expect(submits[1].key).toBe(submits[0].key);
  });

  test('“Save Draft and Exit” keeps an unanswered submission until the story’s status can be read (Codex #212, round 3; REQ-SHR-015)', async ({
    page,
    request,
  }) => {
    await person(page, request, videoDraft(false));
    await page.goto(`${SHARE}?draft=v1`);
    await shown(page, 'Upload your video');
    await hasItsFile(page);
    await stepButton(page, /^\d\. Review/).click();
    await step(page, 'Review and submit');
    // The story is submitted another way (another key, as from another tab); this tab's own
    // submission never reaches api-user, so sending it again is refused as stale (412).
    const keys: (string | undefined)[] = [];
    await page.route(`${STUB_USER_URL}/v1/stories/v1/submit`, async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      keys.push(req.headers()['idempotency-key']);
      if (keys.length > 1) return route.fallback();
      expect(
        (
          await route.fetch({
            headers: { ...req.headers(), 'idempotency-key': randomUUID() },
          })
        ).status(),
      ).toBe(200);
      return route.abort('connectionreset');
    });
    // The first read of the story after that refusal fails.
    let reads = 0;
    await page.route(
      `${STUB_USER_URL}/v1/account/stories/v1`,
      async (route) => {
        if (route.request().method() !== 'GET' || keys.length < 2)
          return route.fallback();
        if (++reads === 1) return route.abort('connectionreset');
        return route.fallback();
      },
    );
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();

    // Refused as stale, but its status can't be read: nothing is confirmed.
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect.poll(() => reads).toBe(1);
    await expect(
      page.getByRole('button', { name: 'Save Draft and Exit' }),
    ).toBeEnabled();
    await expect(
      alert(
        page,
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share/);

    // The submission is still kept: the next try reads the story, which was sent.
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await step(page, 'Thank you for sharing your story');
    await expect(page).toHaveURL(/\/share/);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });
});
