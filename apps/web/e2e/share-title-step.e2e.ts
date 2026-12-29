import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectWholeWords,
  shots,
} from './helpers';
import {
  backToTitle,
  fileName,
  fromPrepare,
  giveTitle,
  person,
  step,
  toTitle,
  toUpload,
} from './recorder';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// The Title step of a video or audio story: what it shows, its glow, and every way in and out.
// Where a story sent back for its file lands is share-media.e2e.ts's. Each test is its own person.

const SHARE = `${WEB_SIGNED_IN_URL}/share`;
const HEADING = 'Give your story a title';
const GONE = 'Your story has no title. Give it one on the Title step first.';
const FORMATS = ['Video', 'Audio'] as const;
const FILE = {
  Video: { name: 'clip.mp4', mimeType: 'video/mp4' },
  Audio: { name: 'spoken.mp3', mimeType: 'audio/mpeg' },
};

const title = (page: Page) => page.getByLabel('Title');
const next = (page: Page) =>
  page.getByRole('button', { name: 'Continue', exact: true });
const back = (page: Page) =>
  page.getByRole('button', { name: 'Back', exact: true });
const stepButton = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Steps' })
    .getByRole('button', { name: new RegExp(`^\\d\\. ${name}`) });
const steps = (page: Page) =>
  page.getByRole('navigation', { name: 'Steps' }).getByRole('button');
const alert = (page: Page, text: string) =>
  page.getByRole('alert').filter({ hasText: text });
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 2, name });

/** A file of the story's kind, chosen on the upload step. */
const chooseFile = (page: Page, format: (typeof FORMATS)[number]) =>
  page
    .getByLabel('Choose a file')
    .setInputFiles({ ...FILE[format], buffer: Buffer.alloc(64 * 1024, 7) });

/** A person who already has the video story `v1`, with its file uploaded. */
async function withDraft(
  page: Page,
  request: APIRequestContext,
  story: Record<string, unknown> = {},
) {
  const id = randomUUID().replace(/-/g, '');
  const seeded = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: {
      testimony: 3,
      stories: [
        {
          id: 'v1',
          title: 'Found',
          primaryFormat: 'video',
          videoId: randomUUID(),
          uploaded: true,
          themeIds: ['healing'],
          ...story,
        },
      ],
    },
  });
  expect(seeded.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  return { headers: { authorization: `Bearer ${fixtureToken(id)}` } };
}

for (const format of FORMATS) {
  test(`${format}: the Title step fits the screen, with whole words and 44 px targets (REQ-SHR-192)`, async ({
    page,
    request,
  }, info) => {
    await person(page, request);
    await toTitle(page, format);
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
    await expectWholeWords(page, 'the steps at the top');
    if (format === 'Audio') return;
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await shots(page, info.project.name, scheme, 'share-title', {
        signedIn: true,
      });
    }
  });
}

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  for (const format of FORMATS) {
    test(`${format}: the title has its own step, then the upload step has no title box and is usable at once (REQ-SHR-192, REQ-SHR-193)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request);
      await toTitle(page, format);
      await expect(steps(page)).toHaveText([
        /^1\. Choose/,
        /^2\. Prepare/,
        '3. Title',
        '4. Upload',
        '5. Details',
        '6. Review',
      ]);
      await expect(stepButton(page, 'Title')).toHaveAttribute(
        'aria-current',
        'step',
      );
      await expect(title(page)).toHaveValue('');
      await expect(title(page)).toHaveAccessibleDescription(
        '0 / 140 characters. A few words people will see first. You can change it later.',
      );
      await expect(page.getByText(/Frankfurt/)).toHaveCount(0);

      // Greyed out until there is more than spaces; nothing is called wrong meanwhile.
      for (const typed of ['', '   ']) {
        await title(page).fill(typed);
        await expect(next(page)).toBeDisabled();
        await title(page).press('Enter');
        await expect(heading(page, HEADING)).toBeVisible();
        await expect(title(page)).not.toHaveAttribute('aria-invalid', 'true');
      }
      await expect(back(page)).toBeEnabled();
      await title(page).fill('T');
      await expect(next(page)).toBeEnabled();
      // Enter in the box continues.
      await title(page).press('Enter');
      await step(page, `Upload your ${fileName(format)}`);

      await expect(title(page)).toHaveCount(0);
      await expect(page.getByText(/Frankfurt/)).toBeVisible();
      for (const control of [
        page.getByRole('button', { name: 'Record now' }),
        page.getByLabel('Choose a file'),
        ...(format === 'Audio' ? [page.getByLabel('Choose a picture')] : []),
        next(page),
      ])
        await expect(control).toBeEnabled();
      await chooseFile(page, format);
      await expect(
        page.getByText(`Uploaded: ${FILE[format].name}`),
      ).toBeVisible();
      expect((await me.uploads()).videos).toMatchObject([{ done: true }]);
      await next(page).click();
      await step(page, 'Add some details');
    });
  }

  test('a written story has no Title step: its title is on the writing step (REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await withDraft(page, request);
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    await expect(title(page)).toBeVisible();
    await expect(steps(page)).toHaveText([
      /^1\. Choose/,
      /^2\. Prepare/,
      '3. Write',
      '4. Details',
      '5. Review',
    ]);
  });

  /** The box's edge, ring and outline, and the theme's ring colour as the browser writes it. */
  const look = (box: Locator) =>
    box.evaluate((el) => {
      const probe = document.createElement('i');
      probe.style.color = 'var(--ring)';
      el.after(probe);
      const ring = getComputedStyle(probe).color;
      probe.remove();
      const s = getComputedStyle(el);
      return {
        ring,
        edge: s.borderTopColor,
        // Tailwind lists its unused shadows too, each at no size.
        glow: / 0px 0px 0px 3px/.test(s.boxShadow),
        outline: s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth),
      };
    });

  for (const scheme of ['dark', 'light'] as const) {
    test(`${scheme} theme: the box glows before it is pressed, and keyboard focus still shows on it (REQ-SHR-194)`, async ({
      page,
      request,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await person(page, request);
      await toTitle(page);
      await expect(title(page)).not.toBeFocused();
      const resting = await look(title(page));
      expect(resting).toMatchObject({
        edge: resting.ring,
        glow: true,
        outline: 0,
      });
      // The heading has the focus: Tab goes to the box.
      await page.keyboard.press('Tab');
      await expect(title(page)).toBeFocused();
      expect(await look(title(page))).toEqual({ ...resting, outline: 2 });
    });
  }

  test('with the system’s own colours forced, the box keeps a highlighted edge and its focus shows (REQ-SHR-194)', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'forced colours are emulated');
    await page.emulateMedia({ forcedColors: 'active' });
    await person(page, request);
    await toTitle(page);
    const highlight = await page.evaluate(() => {
      const probe = document.createElement('i');
      probe.style.color = 'Highlight';
      document.body.append(probe);
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    });
    expect(await look(title(page))).toMatchObject({
      edge: highlight,
      outline: 0,
    });
    await page.keyboard.press('Tab');
    expect(await look(title(page))).toMatchObject({ outline: 2 });
  });

  test('a phone’s keyboard still composing the first word is enough to continue, and the word is kept (REQ-SHR-193)', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'composition is driven through CDP');
    await person(page, request);
    await toTitle(page);
    await title(page).focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', {
      text: 'Fai',
      selectionStart: 3,
      selectionEnd: 3,
    });
    await expect(title(page)).toHaveValue('Fai');
    await expect(next(page)).toBeEnabled();
    await next(page).click();
    await step(page, 'Upload your video');
    await backToTitle(page);
    await expect(title(page)).toHaveValue('Fai');
  });

  test('Back, and the steps at the top: a later step stops at Title until there is one, and the title is kept (REQ-SHR-005, REQ-SHR-006, REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await toTitle(page);
    for (const later of ['Upload', 'Details', 'Review']) {
      await stepButton(page, later).click();
      await expect(page.getByText('Give your story a title.')).toBeVisible();
      await expect(stepButton(page, 'Title')).toHaveAttribute(
        'aria-current',
        'step',
      );
    }
    await expect(title(page)).toHaveAttribute('aria-invalid', 'true');
    await back(page).click();
    await step(page, 'Prepare your story');
    await stepButton(page, 'Review').click();
    await step(page, HEADING);
    await title(page).fill('Found');
    await expect(title(page)).not.toHaveAttribute('aria-invalid', 'true');
    // Past Title, the upload step is the next that needs something.
    await stepButton(page, 'Review').click();
    await step(page, 'Upload your video');
    await expect(alert(page, 'Choose your video to upload.')).toBeVisible();
    await back(page).click();
    await step(page, HEADING);
    await expect(title(page)).toHaveValue('Found');
    await back(page).click();
    await step(page, 'Prepare your story');
    await fromPrepare(page);
    await expect(title(page)).toHaveValue('Found');
  });

  test('the first save makes the draft from the Title step, on a pause or at once on Continue (REQ-SHR-032, REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await toTitle(page);
    await title(page).fill('Typed, then a pause');
    await expect(page).toHaveURL(/[?&]draft=/);
    await expect(heading(page, HEADING)).toBeVisible();

    // A reload carries the draft on, with its title, at the upload step.
    await page.reload();
    await expect(heading(page, 'Upload your video')).toBeVisible();
    await backToTitle(page);
    await expect(title(page)).toHaveValue('Typed, then a pause');
    // Continue sends what was typed just before it.
    const saved = page.waitForRequest((r) => r.method() === 'PATCH');
    await giveTitle(page, 'Typed again');
    expect((await saved).postDataJSON()).toEqual({ title: 'Typed again' });
  });

  test('Continue doesn’t wait for the save: a title that can’t be saved yet is kept, and the upload step says so (REQ-SHR-027, REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await toTitle(page);
    const create = `${STUB_USER_URL}/v1/stories`;
    await page.route(create, (route) =>
      route.request().method() === 'POST'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await title(page).fill('Not lost');
    await next(page).click();
    await step(page, 'Upload your video');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await backToTitle(page);
    await expect(title(page)).toHaveValue('Not lost');
    await page.unroute(create);
    await next(page).click();
    await step(page, 'Upload your video');
    await expect(page).toHaveURL(/[?&]draft=/);
  });

  test('a slow save never moves the person: Back pressed meanwhile holds (REQ-SHR-005, REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await toTitle(page);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`${STUB_USER_URL}/v1/stories`, async (route) => {
      if (route.request().method() === 'POST') await held;
      await route.fallback();
    });
    await title(page).fill('Slowly saved');
    await title(page).press('Enter');
    await step(page, 'Upload your video');
    await backToTitle(page);
    await back(page).click();
    const prepare = page.getByRole('button', { name: 'Upload my video' });
    await expect(prepare).toBeVisible();
    release();
    await expect(page).toHaveURL(/[?&]draft=/);
    await expect(prepare).toBeVisible();
  });

  test('a first save refused for a newer testimony consent asks for it, then goes on to the upload step with the title kept (REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await toTitle(page);
    await me.agreements({ testimony: 2 });
    await title(page).fill('Kept through the consent');
    await next(page).click();
    await step(page, 'Our testimony consent has changed');
    await page
      .locator('label')
      .filter({ hasText: /I agree to/ })
      .click();
    await next(page).click();
    await step(page, 'Upload your video');
    await expect(page).toHaveURL(/[?&]draft=/);
    await backToTitle(page);
    await expect(title(page)).toHaveValue('Kept through the consent');
  });

  test('the browser’s Back and Forward: a draft with a title opens again at its upload step (REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    await toUpload(page, 'Video', 'Found');
    await page.goBack();
    await expect(page).toHaveURL(/\/about$/);
    await page.goForward();
    await expect(heading(page, 'Upload your video')).toBeVisible();
    await backToTitle(page);
    await expect(title(page)).toHaveValue('Found');
  });

  for (const from of ['Your drafts', 'the address'] as const) {
    test(`a draft with a title opens at the upload step, and one without at the Title step, from ${from} (REQ-SHR-192)`, async ({
      page,
      request,
    }) => {
      const open = async (name: RegExp) => {
        await page.goto(from === 'the address' ? `${SHARE}?draft=v1` : SHARE);
        if (from === 'Your drafts')
          await page.getByRole('button', { name }).click();
      };
      await withDraft(page, request);
      await open(/^Continue “Found”/);
      await expect(heading(page, 'Upload your video')).toBeVisible();

      await withDraft(page, request, { title: '' });
      await open(/^Continue/);
      await expect(heading(page, HEADING)).toBeVisible();
      await expect(next(page)).toBeDisabled();
      // Its file, uploaded before, is still there.
      await title(page).fill('Found again');
      await stepButton(page, 'Review').click();
      await step(page, 'Upload your video');
      await expect(
        page.getByText('This story already has a video.'),
      ).toBeVisible();
      await expect(alert(page, 'Choose your video to upload.')).toHaveCount(0);
      await stepButton(page, 'Review').click();
      await step(page, 'Review and submit');
    });
  }

  test('“Change title” on “Review and submit” opens the Title step, and the way back keeps the file (REQ-SHR-022, REQ-SHR-192)', async ({
    page,
    request,
  }) => {
    await withDraft(page, request);
    await page.goto(`${SHARE}?draft=v1`);
    await expect(
      page.getByText('This story already has a video.'),
    ).toBeVisible();
    await stepButton(page, 'Review').click();
    await step(page, 'Review and submit');
    await page.getByRole('button', { name: 'Change title' }).click();
    await step(page, HEADING);
    await title(page).fill('Found, and changed');
    await stepButton(page, 'Review').click();
    await step(page, 'Review and submit');
    await expect(page.locator('#review-title')).toHaveText(
      'Found, and changed',
    );
    // The file's own link still leads to the upload.
    await page.getByRole('button', { name: 'Change your video' }).click();
    await step(page, 'Upload your video');
  });

  test('a title emptied elsewhere while the upload step is open: no upload starts, and the page points to the Title step (REQ-SHR-195)', async ({
    page,
    request,
  }) => {
    const auth = await withDraft(page, request, {
      videoId: undefined,
      uploaded: false,
    });
    await page.goto(`${SHARE}?draft=v1`);
    await expect(heading(page, 'Upload your video')).toBeVisible();
    const story = `${STUB_USER_URL}/v1/account/stories/v1`;
    const { version } = await (await request.get(story, auth)).json();
    // Another tab moves the story on. Our server takes no empty title, so its answer is changed here.
    const edited = await request.patch(`${STUB_USER_URL}/v1/stories/v1`, {
      headers: {
        ...auth.headers,
        'content-type': 'application/merge-patch+json',
        'if-match': `"${version}"`,
      },
      data: { body: 'From the other tab' },
    });
    expect(edited.status()).toBe(200);
    await page.route(story, async (route) => {
      const response = await route.fetch({
        headers: { ...route.request().headers(), 'if-none-match': '' },
      });
      return route.fulfill({
        response,
        json: { ...(await response.json()), title: '' },
      });
    });
    await chooseFile(page, 'Video');
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(alert(page, 'Reload to see')).toHaveCount(0);

    let asked = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/upload-url')) asked++;
    });
    await chooseFile(page, 'Video');
    await expect(alert(page, GONE)).toBeVisible();
    expect(asked).toBe(0);

    await page.unroute(story);
    await backToTitle(page);
    await expect(title(page)).toHaveValue('');
    await giveTitle(page, 'Found again');
    await chooseFile(page, 'Video');
    await expect(page.getByText('Uploaded: clip.mp4')).toBeVisible();
    expect(asked).toBe(1);
  });
});
