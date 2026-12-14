import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { browseFilters } from './helpers';
import {
  SIGNED_IN_NAME,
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
// content hidden from screen readers still fails. Colour contrast skips decoration hidden from
// screen readers (`aria-hidden="true"`), which WCAG 1.4.3 exempts: the giant faded part numbers
// on The Greatest Story are the known case.
//
// Parts drawn by other companies are left out: they are named as known gaps on the
// Accessibility page (WC4), and we can't change them. Stripe's Donate button is the one these
// servers draw (Bunny's player and Clerk's sign-in are stand-ins here).
//
// Animations are off (reduced motion, which the site honours), so nothing is measured halfway
// through a fade.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const DECORATION = '[aria-hidden="true"]';
const OTHER_COMPANIES = 'stripe-buy-button';

async function expectAccessible(page: Page) {
  await page.evaluate(() => document.fonts.ready);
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
  const violations = [...everything.violations, ...contrast.violations].map(
    (v) =>
      `${v.id} (${v.help}): ${v.nodes
        .map((n) => `${n.target.join(' ')} ${n.html.slice(0, 300)}`)
        .join('; ')}`,
  );
  expect(violations, page.url()).toEqual([]);
}

/** A page, once its one h1 shows (the page has drawn, scripts included). */
async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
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

const PUBLIC = [
  '/',
  '/stories',
  '/stories/video-story',
  '/stories/audio-story',
  '/stories/image-story',
  '/stories/long-story',
  '/about',
  '/greatest-story',
  '/get-ready',
  '/next-steps',
  '/faqs',
  '/contact',
  '/donate',
  '/sign-in',
  '/privacy',
  '/privacy/versions/1',
  '/terms',
  '/terms/versions/1',
  '/accessibility',
  '/share',
  '/no-such-page',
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

const STAFF = [
  ['moderator-', '/moderation'],
  ['moderator-', '/moderation?state=hidden'],
  ['moderator-', '/moderation/mod_written'],
  ['moderator-', '/moderation/mod_published'],
  ['admin-', '/moderation/mod_video'],
  ['admin-', '/admin'],
  ['admin-', '/admin/themes'],
  ['admin-', '/admin/limits'],
  ['admin-', '/admin/consent'],
  ['admin-', '/admin/staff'],
  ['admin-', '/admin/block-list'],
] as const;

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

    for (const path of PUBLIC) {
      test(`${path} meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({ page }) => {
        await open(page, path);
        await expectAccessible(page);
      });
    }

    test('Donate with Stripe’s buttons meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await open(page, `${WEB_LIVE_URL}/donate`);
      await expectAccessible(page);
    });

    test('signed in: My submissions, sharing, Stories and the account menu meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      request,
    }) => {
      await person(page, request, MY_STORIES);
      await open(page, `${WEB_SIGNED_IN_URL}/account`);
      await expect(page.getByText('Published one')).toBeVisible();
      await expectAccessible(page);

      await open(page, `${WEB_SIGNED_IN_URL}/stories`);
      await expectAccessible(page);
      await page
        .getByRole('button', { name: `Account: ${SIGNED_IN_NAME}` })
        .click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectAccessible(page);
    });

    test('signed in: each step of sharing a written story, and its errors, meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      request,
    }) => {
      await person(page, request);
      await open(page, `${WEB_SIGNED_IN_URL}/share`);
      await expectAccessible(page);
      await page.getByRole('button', { name: 'Write my story' }).click();
      await expect(
        page.getByRole('heading', { name: 'Your story and your data' }),
      ).toBeVisible();
      await expectAccessible(page);
      await page
        .locator('label')
        .filter({ hasText: /I agree to the testimony consent/ })
        .click();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.getByRole('button', { name: 'Start writing' }).click();
      await expect(
        page.getByRole('heading', { name: 'Write your story' }),
      ).toBeVisible();
      await page.getByLabel('Title').fill('Only a title');
      // A form error: a draft needs some of the story before it can be saved.
      await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'first' }),
      ).toBeVisible();
      await expectAccessible(page);
    });

    test('signed in: agreeing to the terms meets WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
      request,
    }) => {
      await person(page, request, {}, 'unaccepted');
      await open(page, `${WEB_SIGNED_IN_URL}/consent/terms`);
      await expectAccessible(page);
    });

    for (const [role, path] of STAFF) {
      test(`${role.slice(0, -1)}: ${path} meets WCAG 2.2 AA (REQ-LOOK-051)`, async ({
        page,
      }) => {
        await page.addInitScript(
          (s) => window.localStorage.setItem('e2e-session', s),
          `${role}${randomUUID().slice(0, 8)}`,
        );
        await open(page, `${WEB_SIGNED_IN_URL}${path}`);
        await expectAccessible(page);
      });
    }

    test('open states: the phone menu, the Filters panel, an opened FAQ and a story’s transcript meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await open(page, '/faqs');
      await page.getByRole('main').getByRole('button').first().click();
      await expect(
        page.getByRole('main').getByRole('button').first(),
      ).toHaveAttribute('aria-expanded', 'true');
      await expectAccessible(page);

      await open(page, '/stories');
      await browseFilters(page);
      await expectAccessible(page);

      await open(page, '/stories/transcript-audio');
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
      await expect(page.locator('main ul.masonry > li')).toHaveCount(15);
      await context.setOffline(true);
      // To the end of the list itself: with reduced motion the page jumps rather than scrolls,
      // and the page's bottom on a phone is past the list's end by more than a screen.
      await page.locator('[data-near-end]').scrollIntoViewIfNeeded();
      await expect(
        page.getByRole('button', { name: 'Try again' }),
      ).toBeVisible();
      await expectAccessible(page);
      await context.setOffline(false);

      await page.goto(`${WEB_DOWN_URL}/stories`);
      await expect(
        page.getByText('Something went wrong. Please try again later.'),
      ).toBeVisible();
      await expectAccessible(page);
    });

    test('open states: a theme’s dialog, a form error and an “Are you sure?” step in admin meet WCAG 2.2 AA (REQ-LOOK-051)', async ({
      page,
    }) => {
      await page.addInitScript(
        (s) => window.localStorage.setItem('e2e-session', s),
        `admin-${randomUUID().slice(0, 8)}`,
      );
      await open(page, `${WEB_SIGNED_IN_URL}/admin/themes`);
      await page
        .locator('[data-theme="Grief"]')
        .getByRole('button', { name: 'Grief', exact: true })
        .press('Enter');
      await expect(page.getByRole('dialog', { name: 'Grief' })).toBeVisible();
      await expectAccessible(page);

      await open(page, `${WEB_SIGNED_IN_URL}/admin/staff`);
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
      await open(page, `${WEB_SIGNED_IN_URL}/moderation/mod_video`);
      await page.getByRole('button', { name: 'Reject' }).first().click();
      await expectAccessible(page);

      await open(page, `${WEB_SIGNED_IN_URL}/moderation/mod_published`);
      await page.getByRole('button', { name: 'Take down' }).first().click();
      await expectAccessible(page);
    });
  });
}
