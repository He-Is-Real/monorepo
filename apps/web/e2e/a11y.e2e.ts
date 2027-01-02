import { randomUUID } from 'node:crypto';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  accountButton,
  openAccountMenu,
  browseFilters,
  tickStoryBoxes,
} from './helpers';
import {
  FAKE_MEDIA,
  imitate,
  recorderScreen,
  timer,
  toTitle,
  toUpload,
} from './recorder';
import {
  STUB_USER_URL,
  WEB_DOWN_URL,
  WEB_LIVE_URL,
  WEB_SIGNED_IN_URL,
} from './servers';

// The accessibility check (WC5, Joel 2026-12-14): axe-core's WCAG 2.2 A and AA rules on every
// page, in light and dark, on one phone and one desktop: public pages, signed-in pages,
// moderation and admin, and the states that only show after a press or a failure (dialogs, menus,
// error notices, form errors). Any violation fails the test.
//
// Two passes per state. Every rule but colour contrast runs on the whole page, so focusable
// content hidden from screen readers still fails. Colour contrast skips only the decoration
// listed in DECORATION, which WCAG 1.4.3 exempts (pure decoration, no information); text that is
// hidden from screen readers but still read by sighted people (the account button's name, a
// card's NEW) keeps its contrast check.
//
// Parts drawn by other companies are left out: they are named as known gaps on the
// Accessibility page (WC4), and we can't change them. Stripe's Donate button is the one these
// servers draw (Bunny's player and Clerk's sign-in are stand-ins here).
//
// Every state is scanned only once it has drawn what it is for: its own h1, the data or controls
// it loads, and no "Loading…" or error left on it (a page still loading has little to fail).
//
// Animations are off (reduced motion, which the site honours), so nothing is measured halfway
// through a fade.
//
// The recorder's screens run on the browser's fake camera and microphone, as the recorder's own
// tests do (FAKE_MEDIA, set for the whole file: launch options can't change inside a group).
test.use(FAKE_MEDIA);
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/**
 * The only elements colour contrast skips, each with its reason:
 * - `[data-decoration]` on The Greatest Story's giant faded part numbers ("01", "02"…): hidden
 *   from screen readers; each part's heading says what the part is.
 * - `[data-decoration]` on the "Aa" in a related written story's thumbnail without a picture: a
 *   stand-in for the picture, hidden from screen readers; the story's title is beside it.
 */
const DECORATION = '[data-decoration]';
const OTHER_COMPANIES = 'stripe-buy-button';
/** Stripe's Buy Button script as donate.e2e.ts stands in for it: one button per element. */
const STRIPE_STAND_IN = `
customElements.define('stripe-buy-button', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const button = document.createElement('button');
    button.textContent = 'Stripe: ' + this.getAttribute('buy-button-id');
    this.attachShadow({ mode: 'open' }).append(button);
  }
});
`;
const FIXTURES = join(__dirname, 'fixtures');

/**
 * Nothing on the page is still loading, and (unless the state is an error) no error is shown:
 * every error the site shows carries a reference (REQ-ERR-008).
 */
async function expectSettled(page: Page, error: boolean) {
  // Stripe's element keeps its own "Loading…" text under the button it draws over it.
  await expect(
    page
      .getByText(/^Loading\b/)
      .filter({ visible: true })
      .and(page.locator(`:not(${OTHER_COMPANIES})`)),
  ).toHaveCount(0);
  if (!error) await expect(page.locator('[data-reference]')).toHaveCount(0);
}

/**
 * Every colour is measured settled, never partway through a fade. Even with reduced motion, a button
 * that becomes enabled is painted at half strength for one more frame: "Save Draft and Exit" does
 * so when a save ends, which can be while axe runs. So transitions are turned off, not only waited
 * for; animations that end are waited for.
 */
async function endFades(page: Page) {
  await page.addStyleTag({
    content: '*, *::before, *::after { transition-property: none !important; }',
  });
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== 'running' ||
          a.effect?.getComputedTiming().endTime === Infinity,
      ),
  );
}

async function expectAccessible(page: Page, { error = false } = {}) {
  await expectSettled(page, error);
  await page.evaluate(() => document.fonts.ready);
  await endFades(page);
  const everything = await new AxeBuilder({ page })
    .withTags(TAGS)
    .exclude(OTHER_COMPANIES)
    .disableRules(['color-contrast'])
    .analyze();
  const contrast = await new AxeBuilder({ page })
    .withRules(['color-contrast'])
    .exclude(OTHER_COMPANIES)
    .exclude(DECORATION)
    .analyze();
  const violations = [
    ...[...everything.violations, ...contrast.violations].map(
      (v) =>
        `${v.id} (${v.help}): ${v.nodes
          .map((n) => `${n.target.join(' ')} ${n.html.slice(0, 300)}`)
          .join('; ')}`,
    ),
    ...(await edgeProblems(page)),
  ];
  expect(violations, page.url()).toEqual([]);
}

/** The controls whose edge axe doesn't check: the text boxes and the danger buttons. */
const EDGED = [
  '[data-slot="input"]',
  '[data-slot="textarea"]',
  '[data-slot="select-trigger"]',
  '[data-slot="select-native"]',
  '[data-slot="button"][data-variant="danger"]',
].join(',');

/**
 * WCAG 1.4.11 (non-text contrast, WC1; axe doesn't check it): each text box's and danger
 * button's edge (its border where it has one, else its fill) is at least 3:1 against what is
 * behind it. Colours are composited in a canvas, as the browser paints them, ancestors' fills
 * first. A disabled control is exempt, as WCAG allows.
 */
function edgeProblems(page: Page) {
  return page.evaluate((selector) => {
    const ctx = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });
    if (!ctx) return ['no canvas'];
    const paint = (colours: string[]) => {
      ctx.globalCompositeOperation = 'copy';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
      ctx.globalCompositeOperation = 'source-over';
      for (const c of colours) {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
      }
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
      return (x + 0.05) / (y + 0.05);
    };
    const found: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getClientRects().length === 0) continue;
      if (el.matches(':disabled') || el.closest('[aria-hidden="true"]'))
        continue;
      const behind: string[] = [];
      for (let a = el.parentElement; a; a = a.parentElement)
        behind.unshift(getComputedStyle(a).backgroundColor);
      const style = getComputedStyle(el);
      const back = paint(behind);
      const fill = paint([...behind, style.backgroundColor]);
      const edge =
        parseFloat(style.borderTopWidth) >= 1
          ? paint([...behind, style.backgroundColor, style.borderTopColor])
          : fill;
      const best = Math.max(ratio(edge, back), ratio(fill, back));
      if (best < 3)
        found.push(
          `non-text contrast (WCAG 1.4.11): ${el.outerHTML.slice(0, 200)} has an edge of ${best.toFixed(2)}:1`,
        );
    }
    return found;
  }, EDGED);
}

/** A page, once its own h1 shows and, when given, what it loads. */
async function open(
  page: Page,
  url: string,
  h1: string | RegExp,
  loaded?: (page: Page) => Locator,
) {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(h1);
  if (loaded) await expect(loaded(page).first()).toBeVisible();
}

/** A signed-in person of their own in the stub api-user; `prefix` sets the role. */
async function person(
  page: Page,
  request: APIRequestContext,
  seed: Record<string, unknown> = {},
  prefix = '',
) {
  const id = `${prefix}${randomUUID().replace(/-/g, '')}`;
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: seed,
  });
  expect(res.status()).toBe(204);
  await page.addInitScript(
    (session) => window.localStorage.setItem('e2e-session', session),
    id,
  );
}

/** The share flow's step showing, its heading focused. */
const step = (page: Page, name: string) =>
  expect(
    page.getByRole('heading', { level: 2, name, exact: true }),
  ).toBeFocused();
const TEXT =
  'I was lost for years, and I did not think anyone could reach me. '.repeat(5);
const continueButton = (page: Page) =>
  page.getByRole('button', { name: 'Continue', exact: true });

/** A picture drawn in the page, as the browser encodes it. */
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
  return {
    name: 'picture.png',
    mimeType: 'image/png',
    buffer: Buffer.from(bytes),
  };
}

const STORY_CARDS = (page: Page) => page.locator('main ul.masonry > li');

/** Each public page: its h1, and what it loads in the browser, if anything. */
const PUBLIC: [string, string | RegExp, ((page: Page) => Locator)?][] = [
  ['/', /Is God Real\?/],
  ['/stories', 'God Stories', STORY_CARDS],
  ['/stories/video-story', 'Test story: a tall video'],
  ['/stories/audio-story', 'Test story: audio'],
  ['/stories/image-story', 'Test story: a wide image'],
  ['/stories/long-story', 'Test story: a long written story'],
  ['/about', 'The heart behind He Is Real'],
  ['/greatest-story', /The Greatest Story/],
  ['/get-ready', 'Get ready to share'],
  ['/next-steps', 'Next steps'],
  ['/faqs', 'Frequently asked questions'],
  ['/contact', 'Get in touch'],
  ['/donate', 'Giving isn’t open yet'],
  ['/sign-in', 'Welcome'],
  ['/privacy', 'Privacy notice'],
  ['/privacy/versions/1', 'Privacy notice'],
  ['/terms', 'Terms of use'],
  ['/terms/versions/1', 'Terms of use'],
  ['/testimony-consent', 'Testimony consent'],
  ['/testimony-consent/versions/1', 'Testimony consent'],
  ['/social-media-sharing-consent', 'Social media sharing consent'],
  ['/social-media-sharing-consent/versions/0', 'Social media sharing consent'],
  ['/accessibility', 'Accessibility'],
  ['/share', 'Share your story'],
  ['/no-such-page', 'We couldn’t find that page'],
];

const SENT = '2026-10-20T12:00:00.000Z';
/** My submissions with a story in each state, and the testimony consent given. */
const MY_STORIES = {
  testimony: 3,
  stories: [
    { id: 's_draft', status: 'editing', title: 'My draft' },
    {
      id: 's_pending',
      status: 'pending',
      title: 'Waiting one',
      submittedAt: SENT,
    },
    {
      id: 's_live',
      status: 'approved',
      title: 'Published one',
      slug: 'published-one',
      submittedAt: SENT,
    },
    {
      id: 's_changes',
      status: 'editing',
      title: 'Sent back one',
      submittedAt: SENT,
      rejectionFeedback: 'Please say a little more about what changed for you.',
    },
    {
      id: 's_rejected',
      status: 'rejected',
      title: 'Not accepted one',
      submittedAt: SENT,
      rejectionFeedback: 'This isn’t a testimony.',
      decidedAt: '2026-11-03T12:00:00.000Z',
    },
  ].map((s) => ({ ...s, themeIds: ['healing'] })),
};

/** A video draft ready to send, its file at Bunny; `ready`: Bunny has processed it. */
const videoDraft = (ready: boolean) => ({
  testimony: 3,
  stories: [
    {
      id: 'v1',
      title: 'My video',
      primaryFormat: 'video',
      body: 'How I found hope',
      bylineName: 'Ann',
      themeIds: ['healing'],
      videoId: '00000000-0000-4000-8000-0000000000aa',
      uploaded: true,
      ...(ready ? { processing: 'ready' } : {}),
    },
  ],
});

const historyLoaded = (page: Page) => page.locator('[data-history-entry]');
const adminMenuLoaded = (page: Page) =>
  page.getByRole('navigation', { name: 'Admin pages' }).getByRole('link', {
    name: 'Staff',
  });
/** Each moderation and admin page: who sees it, its h1, and the data it loads once signed in. */
const STAFF: [string, string, string, (page: Page) => Locator][] = [
  [
    'moderator-',
    '/moderation',
    'Moderation',
    (p) => p.locator('[data-list-item]'),
  ],
  [
    'admin-',
    '/moderation?state=all&sort=newest',
    'Moderation',
    (p) => p.locator('[data-list-item]'),
  ],
  [
    'moderator-',
    '/moderation?state=hidden',
    'Moderation',
    (p) => p.locator('[data-list-item]'),
  ],
  [
    'moderator-',
    '/moderation/mod_written',
    'A habit that became a faith',
    historyLoaded,
  ],
  [
    'moderator-',
    '/moderation/mod_cooldown',
    'Just uploaded',
    (p) => p.locator('[data-review-wait]'),
  ],
  [
    'moderator-',
    '/moderation/mod_published',
    'Found on a Tuesday',
    historyLoaded,
  ],
  [
    'admin-',
    '/moderation/mod_video',
    'The night I stopped running',
    historyLoaded,
  ],
  // The AI check, switched on for this session: a rating with its bars, and a state with none.
  [
    'moderator-ai-check-',
    '/moderation?sort=rating',
    'Moderation',
    (p) => p.locator('[data-list-item]'),
  ],
  [
    'moderator-ai-check-',
    '/moderation/mod_wait_06',
    'Waiting story 6',
    (p) => p.locator('[data-ai-area]'),
  ],
  [
    'moderator-ai-check-',
    '/moderation/mod_wait_05',
    'Waiting story 5',
    (p) => p.locator('[data-ai-state]'),
  ],
  ['admin-', '/admin', 'Admin', adminMenuLoaded],
  [
    'admin-',
    '/admin/themes',
    'Themes',
    (p) => p.locator('[data-theme="Grief"]'),
  ],
  [
    'admin-',
    '/admin/limits',
    'Submission limits',
    (p) => p.getByLabel('Longest story'),
  ],
  [
    'admin-',
    '/admin/consent',
    'Consent & legal',
    (p) => p.locator('[data-preview]'),
  ],
  [
    'admin-',
    '/admin/get-ready',
    'Get ready texts',
    (p) => p.locator('[data-preview]'),
  ],
  [
    'admin-',
    '/admin/staff',
    'Staff',
    (p) => p.locator('[data-staff-member="joel@heisreal.today"]'),
  ],
  [
    'moderator-',
    '/admin/staff',
    'Staff',
    (p) => p.locator('[data-staff-member="joel@heisreal.today"]'),
  ],
  [
    'admin-',
    '/admin/block-list',
    'Block list',
    (p) => p.locator('[data-blocked="spammer@example.com"]'),
  ],
  ...(['admin-ai-', 'moderator-ai-'] as const).map(
    (who): (typeof STAFF)[number] => [
      who,
      '/admin/ai-check',
      'AI check · v2 Live',
      (p) => p.locator('[data-map-scores]', { hasText: 'version 2' }),
    ],
  ),
  ...(['admin-', 'moderator-'] as const).map((who): (typeof STAFF)[number] => [
    who,
    '/admin/ai-test-dataset',
    'AI Test Dataset',
    (p) => p.locator('[data-dataset-story="ts_kettle"]'),
  ]),
];

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme, reducedMotion: 'reduce' });
    // eslint-disable-next-line no-empty-pattern
    test.beforeEach(({}, info) => {
      test.skip(
        !BEHAVIOUR_DEVICES.includes(info.project.name),
        'one phone and one desktop',
      );
    });

    for (const [path, h1, loaded] of PUBLIC) {
      test(`${path} meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({ page }) => {
        await open(page, path, h1, loaded);
        await expectAccessible(page);
      });
    }

    test('Donate with Stripe’s buttons meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      // Stripe's script answered by a stand-in that draws a button in the element's shadow DOM,
      // as donate.e2e.ts does: nothing reaches Stripe, and the buttons finish loading.
      await page.route(
        /^https:\/\/([a-z0-9-]+\.)*stripe\.(com|network)\//,
        (route) =>
          route.request().url() === 'https://js.stripe.com/v3/buy-button.js'
            ? route.fulfill({
                contentType: 'text/javascript',
                body: STRIPE_STAND_IN,
              })
            : route.abort(),
      );
      await open(page, `${WEB_LIVE_URL}/donate`, 'Support this work', (p) =>
        p.getByRole('button', { name: /^Stripe: / }),
      );
      await expectAccessible(page);
    });

    test('signed in: My submissions, My profile, sharing, Stories and the account menu meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      request,
    }) => {
      await person(page, request, MY_STORIES);
      await open(
        page,
        `${WEB_SIGNED_IN_URL}/my-submissions`,
        'My submissions',
        (p) => p.getByText('Published one'),
      );
      await expectAccessible(page);

      await open(page, `${WEB_SIGNED_IN_URL}/account`, 'My profile', (p) =>
        p.locator('[data-delete-account]'),
      );
      await expectAccessible(page);

      await open(
        page,
        `${WEB_SIGNED_IN_URL}/stories`,
        'God Stories',
        STORY_CARDS,
      );
      await expect(accountButton(page)).toBeVisible();
      await expectAccessible(page);
      await openAccountMenu(page);
      await expectAccessible(page);
    });

    test('signed in: each step of sharing a written story, its picture, and a form error meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      context,
      page,
      request,
    }) => {
      await person(page, request);
      await open(page, `${WEB_SIGNED_IN_URL}/share`, 'Share your story', (p) =>
        p.getByRole('heading', { name: 'How would you like to share?' }),
      );
      await expectAccessible(page);
      await page.getByRole('button', { name: 'Write my story' }).click();
      await step(page, 'Your story and your data');
      await expectAccessible(page);
      await tickStoryBoxes(page);
      await continueButton(page).click();
      await step(page, 'Prepare your story');
      await expectAccessible(page);
      await page.getByRole('button', { name: 'Start writing' }).click();
      await step(page, 'Write your story');
      await page.getByLabel('Title').fill('Only a title');
      // A form error: a draft needs some of the story before it can be saved.
      await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'first' }),
      ).toBeVisible();
      await expectAccessible(page);

      await page.getByLabel('Your story').fill(TEXT);
      await expect(page.getByText('Drag it here, or')).toBeVisible();
      await page
        .getByLabel('Choose a picture')
        .setInputFiles(await drawn(page, 900, 1200));
      await expect(page.locator('[data-picture-preview] img')).toBeVisible();
      await expectAccessible(page);

      await continueButton(page).click();
      await step(page, 'Add some details');
      await page.getByText('Healing', { exact: true }).click();
      // Ticking a theme autosaves: the save button is disabled at half opacity, then enabled
      // a moment before its opacity is back to 1. Scan once the save has finished.
      const save = page.getByRole('button', {
        name: 'Save Draft and Exit',
        exact: true,
      });
      await expect(save).toBeEnabled();
      await expect(save).toHaveCSS('opacity', '1');
      await expectAccessible(page);
      await continueButton(page).click();
      await step(page, 'Review and submit');
      await expectAccessible(page);

      // The last step, for a story already sent, in a page of its own so that only that
      // person's session is set in it.
      await page.close();
      const done = await context.newPage();
      await person(done, request, {
        testimony: 3,
        stories: [
          {
            id: 'sent',
            status: 'pending',
            title: 'How I found hope',
            body: TEXT,
            primaryFormat: 'written',
            themeIds: ['healing'],
          },
        ],
      });
      await done.goto(`${WEB_SIGNED_IN_URL}/share?draft=sent`);
      await expect(
        done.getByRole('heading', {
          level: 2,
          name: 'Thank you for sharing your story',
        }),
      ).toBeVisible();
      await expectAccessible(done);
    });

    test('signed in: the Title step of a video story, empty and with its error, meets WCAG 2.2 AA (REQ-LOOK-051, REQ-SHR-194)', async ({
      page,
      request,
    }) => {
      await person(page, request);
      await toTitle(page);
      await expectAccessible(page);
      await page.getByRole('button', { name: '4. Upload' }).click();
      await expect(page.getByText('Give your story a title.')).toBeVisible();
      await expectAccessible(page);
    });

    test('signed in: sharing a video, its upload and its thumbnail, to Review, meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      request,
    }, info) => {
      await person(page, request);
      await toUpload(page, 'Video', 'Twenty years of searching');
      await expect(
        page.getByText(/MP4, MOV or WebM, up to 4 GB and 15 minutes/),
      ).toBeVisible();
      await expectAccessible(page);
      const video = info.outputPath('clip.mp4');
      copyFileSync(join(FIXTURES, 'portrait.mp4'), video);
      await page.getByLabel('Choose a file').setInputFiles(video);
      await expect(page.getByText(/^Uploaded: clip\.mp4/)).toBeVisible();
      await expect(page.locator('[data-upload-phase]')).toHaveAttribute(
        'data-upload-phase',
        'done',
      );
      await expect(page.getByText('Add a thumbnail (optional)')).toBeVisible();
      await expectAccessible(page);

      // The thumbnail's crop box, then the thumbnail added.
      await page
        .getByLabel('Choose a thumbnail')
        .setInputFiles(await drawn(page, 1200, 1200));
      await expect(page.locator('[data-cropper]')).toBeVisible();
      await expectAccessible(page);
      await page.getByRole('button', { name: 'Use this thumbnail' }).click();
      await expect(page.getByText('Thumbnail added.')).toBeVisible();
      await expectAccessible(page);

      await continueButton(page).click();
      await step(page, 'Add some details');
      await page.getByText('Hope', { exact: true }).click();
      await continueButton(page).click();
      await step(page, 'Review and submit');
      await expect(page.getByText('Your video', { exact: true })).toBeVisible();
      await expectAccessible(page);
    });

    test('signed in: sharing an audio file and its picture meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      request,
    }, info) => {
      await person(page, request);
      await toUpload(page, 'Audio', 'My testimony, spoken');
      await expectAccessible(page);
      const audio = info.outputPath('spoken.mp3');
      writeFileSync(audio, Buffer.alloc(256 * 1024, 7));
      await page.getByLabel('Choose a file').setInputFiles(audio);
      await expect(page.getByText(/^Uploaded: spoken\.mp3/)).toBeVisible();
      await page
        .getByLabel('Choose a picture')
        .setInputFiles(await drawn(page, 1200, 1200));
      await expect(page.locator('[data-picture-preview] img')).toBeVisible();
      await expectAccessible(page);
    });

    for (const [format, device] of [
      ['video', 'camera'],
      ['audio', 'microphone'],
    ] as const) {
      test(`signed in: the ${format} recorder, from its intro to the review, meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({
        page,
        request,
      }) => {
        await person(page, request);
        await imitate(page);
        await toUpload(page, format === 'video' ? 'Video' : 'Audio');
        await page.getByRole('button', { name: 'Record now' }).click();
        await expect(recorderScreen(page, 'intro')).toBeVisible();
        await expect(
          page.getByRole('button', { name: `Turn on ${device}` }),
        ).toBeVisible();
        await expectAccessible(page);

        await page.getByRole('button', { name: `Turn on ${device}` }).click();
        await expect(
          page.getByRole('button', { name: 'Record', exact: true }),
        ).toBeEnabled();
        await expectAccessible(page);

        await page.getByRole('button', { name: 'Record', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
        await expect(timer(page)).toContainText('0:01');
        await expectAccessible(page);

        await page.getByRole('button', { name: 'Pause' }).click();
        await expect(page.getByText('Paused.', { exact: true })).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Resume' }),
        ).toBeVisible();
        await expectAccessible(page);

        await page.getByRole('button', { name: 'Resume' }).click();
        await page.getByRole('button', { name: 'Stop' }).click();
        const review = recorderScreen(page, 'review');
        await expect(
          review.getByText(/^Your recording, \d+:\d\d$/),
        ).toBeVisible();
        await expect(
          review.getByRole('button', { name: 'Use and upload this file' }),
        ).toBeEnabled();
        await expectAccessible(page);
      });

      for (const permission of ['denied', 'prompt'] as const) {
        test(`signed in: the ${format} recorder when the ${device} is refused${permission === 'denied' ? ' and blocked for the site' : ''} meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({
          page,
          request,
        }) => {
          await person(page, request);
          await imitate(page, { permission });
          await toUpload(page, format === 'video' ? 'Video' : 'Audio');
          // getUserMedia refuses, as share-recorder-permission.e2e.ts makes it.
          await page.evaluate(() => {
            (window as unknown as { __gumError?: string }).__gumError =
              'NotAllowedError';
          });
          await page.getByRole('button', { name: 'Record now' }).click();
          await page.getByRole('button', { name: `Turn on ${device}` }).click();
          const blocked = recorderScreen(page, 'blocked');
          await expect(blocked).toHaveAttribute(
            'data-site-blocked',
            String(permission === 'denied'),
          );
          await expect(
            blocked.getByRole('button', { name: 'Try again' }),
          ).toBeVisible();
          await expectAccessible(page, { error: true });
        });
      }
    }

    for (const ready of [true, false]) {
      test(`signed in: my story’s preview, its video ${ready ? 'ready' : 'still with Bunny'}, meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({
        page,
        request,
      }) => {
        await person(page, request, videoDraft(ready));
        await open(
          page,
          `${WEB_SIGNED_IN_URL}/account/stories/v1/preview`,
          'My video',
          (p) =>
            ready
              ? p.locator('iframe[title="Video: My video"]')
              : p.locator('[data-preview-later]'),
        );
        await expect(page.locator('[data-preview-banner]')).toContainText(
          'Only you can see this preview',
        );
        await expectAccessible(page);
      });
    }

    for (const [document, seed, prefix] of [
      ['terms', {}, 'unaccepted'],
      ['testimony', { testimony: 1, principles: 0 }, ''],
    ] as const) {
      test(`signed in: agreeing to the ${document === 'terms' ? 'terms' : 'testimony consent and the sharing principles'}, with each text opened, meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({
        page,
        request,
      }) => {
        await person(page, request, seed, prefix);
        await open(page, `${WEB_SIGNED_IN_URL}/consent/${document}`, /./, (p) =>
          p.locator('[data-agreement]').first(),
        );
        await expect(page).toHaveURL(new RegExp(`/consent/${document}`));
        await expectAccessible(page);
        // Each text opened and, for a changed text, what changed shown.
        const texts = page.locator('[data-agreement]');
        await expect(texts).toHaveCount(document === 'testimony' ? 2 : 1);
        for (const text of await texts.all()) {
          await text.locator('[data-folded-text] summary').click();
          await expect(text.locator('[data-folded-text]')).toHaveAttribute(
            'open',
          );
          if (document === 'testimony') await text.getByRole('switch').click();
        }
        await expectAccessible(page);
      });
    }

    for (const [role, path, h1, loaded] of STAFF) {
      test(`${role.slice(0, -1)}: ${path} meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({
        page,
      }) => {
        await page.addInitScript(
          (s) => window.localStorage.setItem('e2e-session', s),
          `${role}${randomUUID().slice(0, 8)}`,
        );
        await open(page, `${WEB_SIGNED_IN_URL}${path}`, h1, loaded);
        await expectAccessible(page);
      });
    }

    test('an open story of the AI Test Dataset, changed, wrong and behind someone else’s change, meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await page.addInitScript(
        (s) => window.localStorage.setItem('e2e-session', s),
        `moderator-ai-raced-${randomUUID().slice(0, 8)}`,
      );
      await open(
        page,
        `${WEB_SIGNED_IN_URL}/admin/ai-test-dataset`,
        'AI Test Dataset',
        (p) => p.locator('[data-dataset-story="ts_kettle"]'),
      );
      const row = page.locator('[data-dataset-story="ts_kettle"]');
      await row.getByRole('button').click();
      await expect(row.locator('[data-dataset-cover]')).toBeVisible();
      await expectAccessible(page);
      await row.getByRole('button', { name: 'Show the AI ratings' }).click();
      await expect(row.getByRole('list', { name: 'AI ratings' })).toBeVisible();
      await expectAccessible(page);
      await row.getByLabel('Lowest').fill('90');
      await expect(row.getByRole('alert')).toBeVisible();
      await expectAccessible(page);
      await row.getByLabel('Lowest').fill('10');
      await row.getByRole('button', { name: 'Save' }).click();
      await expect(row.getByRole('button', { name: 'Reload' })).toBeVisible();
      await expectAccessible(page);
      await row.getByRole('button', { name: 'Reload' }).click();
      await row.getByRole('button', { name: 'Save' }).click();
      await expect(page.locator('[data-dataset-saved]')).toBeVisible();
      await expectAccessible(page);
    });

    test('the AI check’s runs keep their ratings readable while pointed at (REQ-LOOK-051)', async ({
      page,
    }, info) => {
      test.skip(
        info.project.name.startsWith('phone'),
        'no pointer that hovers',
      );
      await page.addInitScript(
        (s) => window.localStorage.setItem('e2e-session', s),
        `moderator-ai-check-${randomUUID().slice(0, 8)}`,
      );
      await open(
        page,
        `${WEB_SIGNED_IN_URL}/moderation/mod_video`,
        'The night I stopped running',
        (p) => p.locator('[data-ai-area]'),
      );
      await page.getByText('See all 3 runs').click();
      const runs = page.locator('[data-ai-runs] label');
      for (const [i, tone] of ['danger', 'warning', 'success'].entries()) {
        const row = runs.nth(i);
        const resting = await row.evaluate(
          (el) => getComputedStyle(el).backgroundColor,
        );
        await expect(row.locator('[data-slot=status-badge]')).toHaveAttribute(
          'data-tone',
          tone,
        );
        await row.hover();
        await expect(row).not.toHaveCSS('background-color', resting);
        await expectAccessible(page);
      }
    });

    test('the site’s error page, for a failure on the server and a crash in the browser, meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await open(page, '/something-went-wrong', 'Something went wrong', (p) =>
        p.locator('main [data-reference]'),
      );
      await expectAccessible(page, { error: true });

      // Our page's JavaScript fails in the browser: the stories' layout can't watch its size.
      await page.addInitScript(() => {
        window.ResizeObserver = class {
          constructor() {
            throw new Error('e2e: a crash in the page');
          }
        } as unknown as typeof ResizeObserver;
      });
      await open(
        page,
        `${WEB_SIGNED_IN_URL}/stories`,
        'This page stopped working',
        (p) => p.locator('main [data-reference]'),
      );
      await expectAccessible(page, { error: true });
    });

    test('open states: the phone menu, the Filters panel, an opened FAQ and a story’s transcript meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await open(page, '/faqs', 'Frequently asked questions');
      await page.getByRole('main').getByRole('button').first().click();
      await expect(
        page.getByRole('main').getByRole('button').first(),
      ).toHaveAttribute('aria-expanded', 'true');
      await expectAccessible(page);

      await open(page, '/stories', 'God Stories', STORY_CARDS);
      await browseFilters(page);
      await expectAccessible(page);

      await open(page, '/stories/transcript-audio', /./);
      await page
        .getByRole('button', { name: 'Transcript', exact: true })
        .click();
      await expect(
        page.getByRole('button', { name: 'Transcript', exact: true }),
      ).toHaveAttribute('aria-expanded', 'true');
      await expectAccessible(page);

      const menu = page.getByRole('button', { name: 'Menu' });
      if (await menu.isVisible()) {
        await menu.click();
        await expect(
          page.getByRole('navigation', { name: 'Menu' }),
        ).toBeVisible();
        await expectAccessible(page);
      }
    });

    test('open states: error notices when the site can’t load stories meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      context,
    }) => {
      // Loading more while offline: the notice and its Try again.
      await page.goto('/stories');
      await expect(STORY_CARDS(page)).toHaveCount(15);
      await context.setOffline(true);
      // To the end of the list itself: with reduced motion the page jumps rather than scrolls,
      // and the page's bottom on a phone is past the list's end by more than a screen.
      await page.locator('[data-near-end]').scrollIntoViewIfNeeded();
      await expect(
        page.getByRole('button', { name: 'Try again' }),
      ).toBeVisible();
      await expectAccessible(page, { error: true });
      await context.setOffline(false);

      await page.goto(`${WEB_DOWN_URL}/stories`);
      await expect(
        page.getByText('Something went wrong. Please try again later.'),
      ).toBeVisible();
      await expectAccessible(page, { error: true });
    });

    test('open states: a theme’s dialog, a form error and an “Are you sure?” step in admin meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await page.addInitScript(
        (s) => window.localStorage.setItem('e2e-session', s),
        `admin-${randomUUID().slice(0, 8)}`,
      );
      await open(page, `${WEB_SIGNED_IN_URL}/admin/themes`, 'Themes', (p) =>
        p.locator('[data-theme="Grief"]'),
      );
      await page
        .locator('[data-theme="Grief"]')
        .getByRole('button', { name: 'Grief', exact: true })
        .press('Enter');
      await expect(page.getByRole('dialog', { name: 'Grief' })).toBeVisible();
      await expectAccessible(page);

      await open(page, `${WEB_SIGNED_IN_URL}/admin/staff`, 'Staff', (p) =>
        p.locator('[data-staff-member="joel@heisreal.today"]'),
      );
      await page.getByLabel('Email').fill('ann@example.com');
      await page.getByRole('button', { name: 'Add' }).click();
      await expect(
        page.getByText('Enter an @heisreal.today email address.'),
      ).toBeVisible();
      await expectAccessible(page);

      await page
        .getByRole('button', { name: /^Remove / })
        .first()
        .click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expectAccessible(page);
    });

    test('open states: a moderator’s Reject with its note and Take down meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await page.addInitScript(
        (s) => window.localStorage.setItem('e2e-session', s),
        `moderator-${randomUUID().slice(0, 8)}`,
      );
      await open(
        page,
        `${WEB_SIGNED_IN_URL}/moderation/mod_video`,
        'The night I stopped running',
        historyLoaded,
      );
      await page.getByRole('button', { name: 'Reject' }).first().click();
      await expect(page.getByLabel('Your note to the person')).toBeVisible();
      await expectAccessible(page);

      await open(
        page,
        `${WEB_SIGNED_IN_URL}/moderation/mod_published`,
        'Found on a Tuesday',
        historyLoaded,
      );
      await page.getByRole('button', { name: 'Take down' }).first().click();
      await expect(page.getByLabel('Why it’s being taken down')).toBeVisible();
      await expectAccessible(page);
    });
  });
}
