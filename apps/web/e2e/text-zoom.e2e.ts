import { randomUUID } from 'node:crypto';
import { expect, test } from './policy-watch';
import {
  chooseOption,
  enlargeText as enlarge,
  expectFocusedAndUncovered,
  expectNoHorizontalOverflow,
  fontsLoaded,
} from './helpers';
import { giveTitle, person, toTitle } from './recorder';
import { STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// T7 (WCAG 1.4.4): with text at 200% on the smallest phone, every page still fits without
// sideways scrolling and nothing is cut off. A reader's text-size setting scales rem, and so
// does a 200% root font size here; the site sizes its text in rem (never px), and the first
// test proves the prose that matters really doubles (Codex review of #74). Whole-page zoom is covered by the device
// matrix (a 1280 px desktop at 200% is a 640 px viewport).
const PAGES = [
  '/',
  '/stories',
  '/stories?theme=healing',
  '/stories/video-story',
  '/stories/long-words',
  '/stories/long-story',
  '/stories/image-story',
  '/about',
  '/greatest-story',
  '/get-ready',
  '/next-steps',
  '/faqs',
  '/contact',
  '/privacy',
  '/terms',
  '/accessibility',
  '/donate',
  '/stories/no-such-story',
];

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  // The limits page's save bar is also checked on the shortest screen (Codex review of #237),
  // and the opened legal texts' reading width on a landscape phone, where the wider insets
  // from `sm` start (review of #428, round 4).
  const devices = info.title.includes('/admin/limits')
    ? ['phone-320', 'phone-320-landscape']
    : info.title.includes('readably wide')
      ? ['phone-320', 'iphone-se-landscape']
      : info.title.includes('lines up under its words')
        ? ['iphone-se-landscape', 'ipad-mini-portrait', 'desktop-1280']
        : ['phone-320'];
  test.skip(!devices.includes(info.project.name), 'the smallest phone');
});

const fontSize = (locator: import('@playwright/test').Locator) =>
  locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

test('200% text doubles the prose: FAQ answers, story text, page text', async ({
  page,
}) => {
  const sizes = async () => {
    await page.goto('/faqs');
    const question = page.getByRole('button', {
      name: 'What kind of stories can I submit?',
    });
    await question.click();
    const faq = await fontSize(
      page.locator(`#${await question.getAttribute('aria-controls')} p`),
    );
    await page.goto('/stories/long-story');
    await page.getByRole('button', { name: 'Continue reading' }).click();
    const story = await fontSize(
      page.getByText('The last sentence of the long test story.'),
    );
    await page.goto('/privacy');
    const body = await fontSize(page.locator('main p').nth(1));
    return { faq, story, body };
  };
  const normal = await sizes();
  await enlarge(page);
  const doubled = await sizes();
  for (const key of ['faq', 'story', 'body'] as const)
    expect({ [key]: doubled[key] }).toEqual({ [key]: normal[key] * 2 });
});

for (const path of PAGES) {
  test(`200% text: ${path} fits on a 320 px phone (REQ-LOOK-036)`, async ({
    page,
  }) => {
    await enlarge(page);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Measured in the site's own font (DM Sans swaps in when it arrives).
    await fontsLoaded(page);
    expect(
      await page.evaluate(() =>
        parseFloat(getComputedStyle(document.documentElement).fontSize),
      ),
    ).toBe(32);
    await expectNoHorizontalOverflow(page);
    // No heading runs out of its box (a cut-off or overlapping word). Screen-reader-only
    // headings are clipped on purpose.
    const clipped = await page.evaluate(() =>
      Array.from(document.querySelectorAll('main h1, main h2, main h3'))
        .filter((el) => !el.closest('.sr-only'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => (el.textContent ?? '').trim().slice(0, 40)),
    );
    expect(clipped, 'headings cut off').toEqual([]);
  });
}

test('200% text: /admin/limits with its save bar and confirmation fits on the smallest phone', async ({
  page,
}) => {
  await enlarge(page);
  // A session of its own (the stub keeps each session's limits), never shared with a repeat.
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    `admin-text-zoom-limits-${randomUUID()}`,
  );
  await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
  // The box being typed in stays visible above the save bar as it appears (Codex review of
  // #237): the bar keeps to one line with its list of changes folded away.
  const longest = page.getByLabel('Longest story');
  await longest.fill('12000');
  const bar = page.locator('[data-save-bar]');
  await expect(bar).toContainText('1 change not saved yet');
  await expectFocusedAndUncovered(longest);
  // One group at a time, from the "Group" drop-down on a phone.
  const group = page.getByLabel('Group', { exact: true });
  await chooseOption(group, 'Media and uploads');
  await expectNoHorizontalOverflow(page);
  await page.getByLabel('Largest video file').fill('10240');
  await chooseOption(group, 'Rate limit');
  const uploads = page.getByLabel('Upload attempts one person can start');
  await uploads.fill('10000');
  await expect(bar).toContainText('3 changes not saved yet');
  await expectFocusedAndUncovered(uploads);
  // The list of changes opens from its button, and fits too.
  const list = bar.getByRole('list', { name: 'Changes not saved yet' });
  await expect(list).toBeHidden();
  const show = bar.getByRole('button', { name: 'Show changes' });
  await expect(show).toHaveAttribute('aria-expanded', 'false');
  await show.click();
  const hide = bar.getByRole('button', { name: 'Hide changes' });
  await expect(hide).toHaveAttribute('aria-expanded', 'true');
  // Shown, the list keeps the bar to its share of the screen; going back to a box folds it
  // away, so the box is never under the bar (Codex review of #237, round 2).
  await page.keyboard.press('Shift+Tab');
  const box = page.locator('input:focus');
  await expect(box).toHaveCount(1);
  await expect(show).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toBeHidden();
  await expectFocusedAndUncovered(box);
  const { height, viewport } = await bar.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    viewport: window.innerHeight,
  }));
  expect(height).toBeLessThanOrEqual(viewport * 0.4);
  for (const name of ['Undo', 'Save'])
    await expect(bar.getByRole('button', { name, exact: true })).toBeInViewport(
      {
        ratio: 1,
      },
    );
  await show.click();
  await expect(hide).toHaveAttribute('aria-expanded', 'true');
  await expect(list).toContainText('Longest story: 10,000 → 12,000 characters');
  await expectNoHorizontalOverflow(page);
  await bar.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

/**
 * How wide the opened text's lines are: the inside of its scroll box, less its padding. With
 * text at 200% the box's padding and the panel's indent stack up; below this the words break
 * into fragments. Measured on the folded texts, /consent and Share's sharing box: on a 320 px
 * phone 104 and 70 px with rem insets, 216 and 182 px with px insets; on a 667 px landscape
 * phone, where the wider insets start, 339 and 143 px with rem insets, 421 and 225 px in px.
 */
const READABLE_WIDTH = 180;
async function expectReadableWidth(
  within: import('@playwright/test').Page | import('@playwright/test').Locator,
) {
  const box = within.locator('[data-folded-text] [data-slot="scroll-box"]');
  await expect(box).toBeVisible();
  const width = await box.evaluate((el) => {
    const style = getComputedStyle(el);
    return (
      el.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight)
    );
  });
  expect(width, 'the opened text’s reading width').toBeGreaterThanOrEqual(
    READABLE_WIDTH,
  );
}

/**
 * A person of their own at the stub api-user, never shared with a repeat (the prefix keeps their
 * role), with text at 200%.
 */
async function asPerson(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  prefix: string,
  seed: object,
) {
  const session = `${prefix}-${randomUUID()}`;
  await request.post(`${STUB_USER_URL}/__e2e/sessions/${session}`, {
    data: seed,
  });
  await enlarge(page);
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}

// Plan 4e: the agreement steps (first time and with a redline) and /admin/consent with its
// confirmation, each as its own person at the stub api-user.
for (const [name, seed, path, prefix] of [
  ['first terms', { terms: null }, '/consent/terms', 'unaccepted-text-zoom'],
  ['changed terms', { terms: 0 }, '/consent/terms', 'text-zoom-terms'],
  [
    'testimony consent and sharing principles',
    { testimony: 1, principles: 0 },
    '/consent/testimony',
    'text-zoom-testimony',
  ],
] as const) {
  test(`200% text: ${path} (${name}) fits on a phone, the opened text readably wide (REQ-LOOK-036, REQ-CON-055)`, async ({
    page,
    request,
  }) => {
    await asPerson(page, request, prefix, seed);
    await page.goto(`${WEB_SIGNED_IN_URL}${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const texts = page.locator('[data-agreement]');
    await expect(texts).toHaveCount(path === '/consent/testimony' ? 2 : 1);
    // Opened, and for a changed text with what changed shown, it still fits, and its lines
    // stay wide enough to read.
    for (const text of await texts.all()) {
      await text.locator('[data-folded-text] summary').click();
      await expect(text.locator('[data-folded-text]')).toHaveAttribute('open');
      await expectReadableWidth(text);
      if (name !== 'first terms') {
        await text.getByRole('switch').click();
        await expect(text.locator('[data-redline]')).toBeVisible();
        await expectReadableWidth(text);
      }
    }
    await expectNoHorizontalOverflow(page);
  });
}

// From `sm` the opened text lines up under the words "Read the …". Its indent is in px
// (so 200% text keeps the reading width, #428); the words' place must not grow with the text
// either, or with large text the opened text starts left of them.
test('200% text: the opened terms still lines up under its words, as at normal text (REQ-LOOK-036, REQ-CON-055)', async ({
  page,
  request,
}) => {
  const offset = async () => {
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms`);
    const folded = page.locator('[data-folded-text]');
    await folded.locator('summary').click();
    await expect(folded).toHaveAttribute('open');
    const words = await folded
      .locator('summary > span:not([aria-hidden])')
      .boundingBox();
    const content = await folded
      .locator('[data-disclosure-content] > *')
      .first()
      .boundingBox();
    return (content?.x ?? 0) - (words?.x ?? 0);
  };
  const session = `unaccepted-text-zoom-${randomUUID()}`;
  await request.post(`${STUB_USER_URL}/__e2e/sessions/${session}`, {
    data: { terms: null },
  });
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
  const normal = await offset();
  await enlarge(page);
  const enlarged = await offset();
  expect(
    Math.abs(enlarged - normal),
    'opened text vs its words',
  ).toBeLessThanOrEqual(0.5);
});

for (const path of ['/admin/consent', '/admin/get-ready'])
  test(`200% text: ${path} fits on a 320 px phone`, async ({
    page,
    request,
  }) => {
    await asPerson(page, request, `admin-zoom-${path.split('/').at(-1)}`, {});
    await page.goto(`${WEB_SIGNED_IN_URL}${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByRole('textbox').fill('A new version.');
    await page.getByRole('button', { name: /^Save as version/ }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

// The same texts inside Share: the testimony consent before a first story, and the optional
// sharing box on the Review step (REQ-SHR-142), opened at 200% text on the smallest phone and a
// landscape phone.
for (const where of ['testimony consent', 'sharing box'] as const) {
  test(`200% text: Share's ${where}, opened, fits on a phone with its text readably wide (REQ-LOOK-036, REQ-CON-055)`, async ({
    page,
    request,
  }) => {
    await asPerson(
      page,
      request,
      'text-zoom-share',
      where === 'testimony consent'
        ? {}
        : {
            testimony: 3,
            stories: [
              {
                id: 'zoomed',
                title: 'Almost there',
                body: 'I was lost for years, and I did not think anyone could reach me. '.repeat(
                  5,
                ),
                primaryFormat: 'written',
                themeIds: ['hope'],
              },
            ],
          },
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/share`);
    if (where === 'testimony consent') {
      await page.getByRole('button', { name: 'Write my story' }).click();
      await expect(
        page.locator('[data-agreement="testimony-consent"]'),
      ).toBeVisible();
    } else {
      await page
        .getByRole('button', { name: 'Continue “Almost there”' })
        .click();
      for (let i = 0; i < 2; i++)
        await page
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
      await expect(page.locator('[data-sharing-box]')).toBeVisible();
    }
    // The first story's step has two texts, each opened.
    const texts = page.locator('[data-folded-text]');
    await expect(texts).toHaveCount(where === 'testimony consent' ? 2 : 1);
    for (const text of await texts.all()) {
      await text.locator('summary').click();
      await expect(text).toHaveAttribute('open');
      await expectReadableWidth(text.locator('..'));
    }
    await expectNoHorizontalOverflow(page);
  });
}

// The Title step, with six steps at the top and the glowing box, and the upload step after it.
for (const format of ['Video', 'Audio'] as const) {
  test(`200% text: Share's ${format.toLowerCase()} Title and upload steps fit on a 320 px phone (REQ-LOOK-036, REQ-SHR-192)`, async ({
    page,
    request,
  }) => {
    await enlarge(page);
    await person(page, request);
    await toTitle(page, format);
    await fontsLoaded(page);
    await expectNoHorizontalOverflow(page);
    await giveTitle(page, 'A title', format);
    await expectNoHorizontalOverflow(page);
  });
}
