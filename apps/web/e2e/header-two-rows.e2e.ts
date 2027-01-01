import { expect, type Locator, type Page, test } from './policy-watch';
import {
  enlargeText,
  expectAllTargets,
  expectNoHorizontalOverflow,
  fontsLoaded,
} from './helpers';
import { SIGNED_IN_NAME, WEB_SIGNED_IN_URL } from './servers';

// The header's two tidy rows, from 640 px until it becomes one row at 1280 px: the logo,
// then Share, the theme button and, ending the row, the account, 10 px of space above and
// below; a line across the whole window; and the links centred under it.

const WIDTHS = [640, 800, 1024, 1216, 1279];

type Box = { x: number; y: number; width: number; height: number };
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;

async function box(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  if (!b) throw new Error('not rendered');
  return b;
}

const nav = (page: Page) =>
  page.getByRole('navigation', { name: 'Main navigation' });
const actions = (page: Page) => page.locator('[data-header-actions]');
const share = (page: Page) =>
  actions(page).getByRole('link', { name: 'Share your story' });
const theme = (page: Page) =>
  actions(page).getByRole('button', { name: /theme/i });

/**
 * The signed-in server's person has a long name; this gives the page's person a short one. The
 * browser keeps a page answered here from calling api-user, so their role stays unknown to it.
 */
async function useShortName(page: Page) {
  await page.route(`${WEB_SIGNED_IN_URL}/`, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({
      response,
      body: body.replaceAll(SIGNED_IN_NAME, 'Joel'),
    });
  });
}

/** Api-user makes a session starting `admin` an Admin (stub-api-user.mjs). */
const useSession = (page: Page, session: string) =>
  page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );

interface Visitor {
  who: string;
  url: string;
  account: (page: Page) => Locator;
  prepare?: (page: Page) => Promise<unknown>;
  staff?: boolean;
}
const signedInAs = (name: string) => (page: Page) =>
  page.getByRole('button', { name: `Account: ${name}`, exact: true });
const VISITORS: Visitor[] = [
  {
    who: 'signed out',
    url: '/',
    account: (page) => actions(page).getByRole('link', { name: 'Sign in' }),
  },
  {
    who: 'a short name',
    url: `${WEB_SIGNED_IN_URL}/`,
    account: signedInAs('Joel'),
    prepare: useShortName,
  },
  {
    who: 'a long name',
    url: `${WEB_SIGNED_IN_URL}/`,
    account: signedInAs(SIGNED_IN_NAME),
  },
  {
    who: 'staff',
    url: `${WEB_SIGNED_IN_URL}/`,
    account: signedInAs(SIGNED_IN_NAME),
    prepare: (page) => useSession(page, 'admin-two-rows'),
    staff: true,
  },
];

test.describe('two-row header', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      info.project.name !== 'desktop-1280',
      'the tests set their own widths',
    );
  });

  for (const { who, url, account, prepare, staff } of VISITORS)
    test(`${who}: the account ends the row, clear of a full-width line, over centred links (REQ-LOOK-053)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: WIDTHS[0], height: 800 });
      await prepare?.(page);
      await page.goto(url);
      await expect(account(page)).toBeVisible();
      await expect(nav(page)).toHaveAttribute('data-role-known', '');
      await expect(nav(page).getByRole('link', { name: 'Admin' })).toHaveCount(
        staff ? 1 : 0,
      );
      await fontsLoaded(page);

      for (const width of WIDTHS)
        await test.step(`${width} px`, async () => {
          await page.setViewportSize({ width, height: 800 });
          await expectNoHorizontalOverflow(page);
          await expectAllTargets(page);
          await expect(page.getByRole('button', { name: 'Menu' })).toBeHidden();

          // At the end: Share and the theme button 8 px apart, then the account.
          const logo = await box(
            page.getByRole('link', { name: 'He Is Real Today, home' }),
          );
          const row = [
            await box(share(page)),
            await box(theme(page)),
            await box(account(page)),
          ];
          expect(row[1].x - right(row[0]), 'Share to theme').toBeCloseTo(8, 0);
          // The account ends the row: "Sign in" itself, or the ▾ of the person's button, drawn
          // 4 px inside its icon. A short name's spare room is before it: its place keeps one
          // width for every name (header.e2e.ts proves nothing moves as it loads).
          const end =
            who === 'signed out'
              ? right(row[2])
              : right(await box(account(page).locator('svg'))) - 4;
          expect(end, "the account's end").toBeCloseTo(width - 40, 0);
          const spare = row[2].x - right(row[1]);
          expect(spare, 'theme to account').toBeGreaterThanOrEqual(7.5);
          expect(spare, 'theme to account').toBeLessThanOrEqual(
            who === 'a short name' ? 64 : 8.5,
          );
          expect(logo.x, "the logo's start").toBeCloseTo(40, 0);

          // 10 px above and below them; the line runs across the whole window.
          const line = await box(nav(page));
          expect(line.x, "the line's start").toBeCloseTo(0, 0);
          expect(line.width, "the line's length").toBeCloseTo(width, 0);
          expect(
            await nav(page).evaluate(
              (el) => getComputedStyle(el).borderTopWidth,
            ),
          ).toBe('1px');
          for (const b of [logo, ...row]) {
            expect(b.y, 'space above').toBeCloseTo(10, 0);
            expect(line.y - bottom(b), 'space above the line').toBeCloseTo(
              10,
              0,
            );
          }

          // The links, a staff member's Admin with them: centred, one row, evenly spaced.
          const links: Box[] = [];
          for (const link of await nav(page).getByRole('link').all())
            links.push(await box(link));
          const gaps = links.slice(1).map((l, i) => l.x - right(links[i]));
          for (const l of links) expect(l.y, 'one row').toBeCloseTo(links[0].y);
          for (const gap of gaps)
            expect(gap, 'space between links').toBeCloseTo(
              width < 768 ? 24 : 36,
              0,
            );
          expect(
            (links[0].x + right(links[links.length - 1])) / 2,
            'the middle of the links',
          ).toBeCloseTo(width / 2, 0);
        });
    });

  test('a common name is shown whole and a long one is cut short (REQ-LOOK-053)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 800 });
    const cut = () =>
      page
        .getByRole('button', { name: /^Account: / })
        .locator('span', { hasText: /\w/ })
        .evaluate((el) => el.scrollWidth > el.clientWidth);
    await page.goto(`${WEB_SIGNED_IN_URL}/`);
    await expect(signedInAs(SIGNED_IN_NAME)(page)).toBeVisible();
    await fontsLoaded(page);
    expect(await cut(), 'Bartholomew is cut short').toBe(true);
    await useShortName(page);
    await page.reload();
    await expect(signedInAs('Joel')(page)).toBeVisible();
    await fontsLoaded(page);
    expect(await cut(), 'Joel is cut short').toBe(false);
  });

  // The link comes once api-user has said who this is, after the page is on screen.
  // With enlarged text these are the narrowest windows that keep this header.
  const ARRIVALS: { width: number; text?: number; scrollbar?: number }[] = [
    ...WIDTHS.map((width) => ({ width })),
    { width: 640, scrollbar: 17 },
    { width: 750, text: 125 },
    { width: 1164, text: 200 },
  ];
  for (const { width, text = 100, scrollbar = 0 } of ARRIVALS)
    test(`at ${width} px${text > 100 ? ` with ${text}% text` : ''}${scrollbar ? ` with a ${scrollbar} px scrollbar` : ''} the links are centred again when the Admin link appears, and nothing else moves (REQ-LOOK-053, REQ-ADM-007)`, async ({
      page,
    }) => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        (u) => u.pathname === '/v1/account',
        async (route) => {
          await held;
          await route.continue();
        },
      );
      await useSession(page, 'admin-two-rows-held');
      if (text > 100) await enlargeText(page, text);
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${WEB_SIGNED_IN_URL}/`);
      await expect(signedInAs(SIGNED_IN_NAME)(page)).toBeVisible();
      await fontsLoaded(page);
      // Headless browsers draw no scrollbar, so this takes its room from the page. As with a real
      // one, the window's width (what `sm:` looks at) stays the same.
      if (scrollbar)
        await page.addStyleTag({
          content: `body { margin-right: ${scrollbar}px !important; }`,
        });
      expect((await box(page.getByRole('banner'))).width).toBe(
        width - scrollbar,
      );
      const places = async () => ({
        header: await box(page.getByRole('banner')),
        share: await box(share(page)),
        theme: await box(theme(page)),
      });
      const before = await places();
      await expect(nav(page).locator('[data-staff-link]')).toHaveCount(0);
      release();
      await expect(
        nav(page).getByRole('link', { name: 'Admin' }),
      ).toBeVisible();
      expect(await places()).toEqual(before);
      const logo = page.getByRole('link', { name: 'He Is Real Today, home' });
      expect((await box(logo)).y, 'one first row').toBeLessThan(
        bottom(before.share),
      );
      expect(before.share.y, 'one first row').toBeLessThan(
        bottom(await box(logo)),
      );

      const links: Box[] = [];
      for (const link of await nav(page).getByRole('link').all())
        links.push(await box(link));
      expect(new Set(links.map((l) => l.y)).size, 'lines of links').toBe(1);
      expect(right(links[6]), "Admin's end").toBeLessThanOrEqual(
        width - scrollbar,
      );
      expect(
        (links[0].x + right(links[6])) / 2,
        'the middle of the links',
      ).toBeCloseTo((width - scrollbar) / 2, 0);
    });

  // Staff and everyone else alike, so nothing moves as the Admin link arrives in the menu.
  for (const { width, text } of [
    { width: 640, text: 110 },
    { width: 749, text: 125 },
    { width: 1024, text: 200 },
    { width: 1163, text: 200 },
  ])
    test(`at ${width} px with ${text}% text everyone has the phone header, and nothing moves when the Admin link arrives (REQ-LOOK-039, REQ-ADM-007)`, async ({
      page,
    }) => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        (u) => u.pathname === '/v1/account',
        async (route) => {
          await held;
          await route.continue();
        },
      );
      await useSession(page, 'admin-large-text');
      await enlargeText(page, text);
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${WEB_SIGNED_IN_URL}/`);
      const menu = page.getByRole('button', {
        name: `Menu and account: ${SIGNED_IN_NAME}`,
      });
      await expect(menu).toBeVisible();
      await fontsLoaded(page);
      await expect(nav(page)).toBeHidden();
      await expect(share(page)).toBeHidden();
      await expect(signedInAs(SIGNED_IN_NAME)(page)).toBeHidden();
      await expectNoHorizontalOverflow(page);
      const places = async () => ({
        header: await box(page.getByRole('banner')),
        theme: await box(theme(page)),
        menu: await box(menu),
      });
      const before = await places();
      expect(before.menu.y, 'one row').toBeCloseTo(before.theme.y, 0);
      release();
      await menu.click();
      await expect(
        page
          .getByRole('navigation', { name: 'Menu' })
          .getByRole('link', { name: 'Admin' }),
      ).toBeVisible();
      await expectAllTargets(page);
      expect(await places()).toEqual(before);
    });

  test('text enlarged or shrunk while a menu is open closes it, and the other header takes over (REQ-LOOK-039)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto(`${WEB_SIGNED_IN_URL}/`);
    const account = signedInAs(SIGNED_IN_NAME)(page);
    await account.click();
    await expect(page.getByRole('dialog', { name: 'Account' })).toBeVisible();
    const textSize = (size: string) =>
      page.evaluate((s) => {
        document.documentElement.style.fontSize = s;
      }, size);
    await textSize('200%');
    const menu = page.locator('[data-mobile-nav] > button');
    await expect(menu).toBeFocused();
    await expect(page.getByRole('dialog', { name: 'Account' })).toHaveCount(0);
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await textSize('100%');
    await expect(account).toBeFocused();
    await expect(page.locator('[data-mobile-nav] > div')).toBeHidden();
  });
});
