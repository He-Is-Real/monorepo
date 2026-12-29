import { expect, type Locator, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  accountButton,
  enlargeText,
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectTarget,
  fontsLoaded,
  looksSignedIn,
} from './helpers';
import { SIGNED_IN_NAME, WEB_SIGNED_IN_URL } from './servers';

// The phone header, below 640 px (PH1): a signed-in person's one button, holding the menu lines and
// their letter, opens one menu with their account and the site's links; signed out, "Sign in" and
// the plain menu button. The theme button sits right beside what follows it, and nothing moves when
// the page learns who is looking. Every test is on the smallest phone and sets other widths itself.

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    info.project.name !== BEHAVIOUR_DEVICES[0],
    'the smallest phone; the tests set their own widths',
  );
});

const WIDTHS = [320, 375, 639];
const SITE_LINKS = [
  'Stories',
  'About',
  'FAQs',
  'Greatest Story',
  'Contact',
  'Donate',
];

const header = (page: Page) => page.getByRole('banner');
const menuButton = (page: Page) =>
  header(page).getByRole('button', { name: /^Menu/ });
const theme = (page: Page) =>
  header(page).getByRole('button', { name: /theme/i });
const signIn = (page: Page) =>
  header(page).getByRole('link', { name: 'Sign in' });
const siteLinks = (page: Page) =>
  page.getByRole('navigation', { name: 'Menu' });
/** The whole menu: everything a person can press in it, in reading order, by its words. */
const menuItems = (page: Page) =>
  page
    .locator('[data-mobile-nav]')
    .locator('nav a, a[href="/share"], button:not([aria-expanded])')
    .filter({ visible: true });

const useSession = (page: Page, session: string) =>
  page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );

/**
 * Gives the signed-in server's person another name. The browser keeps a page answered here from
 * calling api-user, so their role stays unknown to it.
 */
async function useName(page: Page, name: string) {
  await page.route(`${WEB_SIGNED_IN_URL}/`, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({
      response,
      body: body.replaceAll(SIGNED_IN_NAME, name),
    });
  });
}

/** Keeps who is looking unknown, as while Clerk loads, until the function it returns is called. */
async function holdSession(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      e2eHoldSession?: Promise<void>;
      e2eRelease?: () => void;
    };
    w.e2eHoldSession = new Promise((done) => {
      w.e2eRelease = done;
    });
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { e2eRelease: () => void }).e2eRelease(),
    );
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not rendered');
  return b;
}

/** The space between the theme button and what follows it, and between the last button and the edge. */
async function ends(page: Page, next: Locator) {
  const t = await box(theme(page));
  const n = await box(next);
  const last = await box(menuButton(page));
  return {
    beside: n.x - (t.x + t.width),
    sameRow: Math.abs(n.y - t.y) < 1,
    edge: (page.viewportSize()?.width ?? 0) - (last.x + last.width),
  };
}
const AT_THE_END = { beside: 4, sameRow: true, edge: 16 };

test('signed in: one button holds the menu and the letter, and its menu has the account, the site and Sign out, in order (REQ-LOOK-054, REQ-ACC-070)', async ({
  page,
}) => {
  await useSession(page, 'user-phone-header');
  await page.goto(`${WEB_SIGNED_IN_URL}/about`);
  const button = page.getByRole('button', {
    name: `Menu and account: ${SIGNED_IN_NAME}`,
    exact: true,
  });
  await expect(button).toBeVisible();
  // The one button: no other for the account.
  await expect(header(page).getByRole('button')).toHaveCount(2);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button.locator('[data-initial]')).toHaveAttribute(
    'data-initial',
    SIGNED_IN_NAME[0],
  );
  await expectTarget(page, button);

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(siteLinks(page)).toHaveAttribute('data-role-known', '');
  await expect(page.locator('[data-mobile-nav]')).toContainText(
    `Signed in as ${SIGNED_IN_NAME}`,
  );
  await expect(menuItems(page)).toHaveText([
    'My submissions',
    'My profile',
    ...SITE_LINKS,
    'Share your story',
    'Sign out',
  ]);
  await expectAllTargets(page);
  await expectNoHorizontalOverflow(page);

  await button.click();
  await expect(siteLinks(page)).toBeHidden();
});

test('staff have "Admin" after the site’s links (REQ-ACC-070, REQ-ADM-007)', async ({
  page,
}) => {
  await useSession(page, 'admin-phone-header');
  await page.goto(`${WEB_SIGNED_IN_URL}/`);
  await accountButton(page).click();
  await expect(menuItems(page)).toHaveText([
    'My submissions',
    'My profile',
    ...SITE_LINKS,
    'Admin',
    'Share your story',
    'Sign out',
  ]);
});

test('signed out: "Sign in" and the plain menu button, with no account in the menu (REQ-LOOK-054, REQ-ACC-070)', async ({
  page,
}) => {
  await page.goto('/');
  await expect(signIn(page)).toBeVisible();
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(button.locator('[data-initial]')).toHaveCount(0);
  await button.click();
  await expect(menuItems(page)).toHaveText([...SITE_LINKS, 'Share your story']);
  await expect(page.getByText('Signed in as')).toHaveCount(0);
});

for (const { who, url, guess } of [
  { who: 'signed out', url: '/', guess: false },
  { who: 'signed in', url: `${WEB_SIGNED_IN_URL}/`, guess: true },
]) {
  test(`${who}: the theme button is right beside what follows it, and nothing moves when the page learns who is looking (REQ-LOOK-055, REQ-ACC-009)`, async ({
    page,
    context,
  }) => {
    if (guess) await looksSignedIn(context, WEB_SIGNED_IN_URL);
    await useName(page, 'Joel');
    const release = await holdSession(page);
    for (const width of WIDTHS)
      for (const menu of ['shut', 'open'])
        await test.step(`${width} px, menu ${menu}`, async () => {
          await page.setViewportSize({ width, height: 800 });
          await page.goto(url);
          // The button React runs, not the disclosure before it.
          const button = page.getByRole('button', {
            name: 'Menu',
            exact: true,
          });
          await expect(button).toBeVisible();
          await fontsLoaded(page);
          if (menu === 'open') await button.click();
          await expect(signIn(page)).toBeHidden();
          const places = () =>
            header(page)
              .locator('a, button, svg')
              .filter({ visible: true })
              .evaluateAll((els) =>
                els.map((el) => {
                  const { x, y, width: w } = el.getBoundingClientRect();
                  const what =
                    el.tagName === 'svg'
                      ? el.innerHTML
                      : (el.getAttribute('href') ??
                        (/theme/i.exec(el.ariaLabel ?? '') ? 'theme' : 'menu'));
                  return `${what} at ${x},${y}, ${w} wide`;
                }),
              );
          const held = await places();
          await page.evaluate(() => {
            const w = window as unknown as { shifts: number };
            w.shifts = 0;
            new PerformanceObserver((list) => {
              for (const e of list.getEntries())
                w.shifts += (e as unknown as { value: number }).value;
            }).observe({ type: 'layout-shift' });
          });

          await release();
          const next = guess ? accountButton(page) : signIn(page);
          await expect(next).toBeVisible();
          // Everything that was there is where it was; the account's own parts have joined it.
          expect(await places()).toEqual(expect.arrayContaining(held));
          expect(
            await page.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() =>
                      done((window as unknown as { shifts: number }).shifts),
                    ),
                  ),
                ),
            ),
            'layout shift',
          ).toBe(0);
          const { beside, sameRow, edge } = await ends(page, next);
          expect(beside).toBeCloseTo(AT_THE_END.beside, 0);
          expect(edge).toBeCloseTo(AT_THE_END.edge, 0);
          expect(sameRow).toBe(true);
        });
  });

  // The server's guess is only about room: when it is wrong (a sign-in that ended while the browser
  // was closed, or cookies cleared by hand), the page still ends as the person really is.
  test(`${who}, though the server guessed otherwise: the header still ends right (REQ-LOOK-055, REQ-ACC-070)`, async ({
    page,
    context,
    baseURL,
  }) => {
    if (!guess) await looksSignedIn(context, baseURL ?? '');
    await page.goto(url);
    const next = guess ? accountButton(page) : signIn(page);
    await expect(next).toBeVisible();
    await fontsLoaded(page);
    const { beside, sameRow, edge } = await ends(page, next);
    expect(beside).toBeCloseTo(AT_THE_END.beside, 0);
    expect(edge).toBeCloseTo(AT_THE_END.edge, 0);
    expect(sameRow).toBe(true);
    await menuButton(page).click();
    await expect(menuItems(page).filter({ hasText: 'Sign out' })).toHaveCount(
      guess ? 1 : 0,
    );
    await expect(page.getByText('Signed in as')).toHaveCount(guess ? 1 : 0);
  });
}

test('before the page knows, nothing of an account can be seen, heard or reached (REQ-ACC-009)', async ({
  page,
  context,
}) => {
  await looksSignedIn(context, WEB_SIGNED_IN_URL);
  await holdSession(page);
  await page.goto(`${WEB_SIGNED_IN_URL}/`);
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  await button.click();
  await expect(menuItems(page)).toHaveText([...SITE_LINKS, 'Share your story']);
  // Tab and Shift+Tab go round what is there.
  await page.keyboard.press('Shift+Tab');
  const last = menuItems(page).last();
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menuItems(page).first()).toBeFocused();
});

test('by keyboard: Tab goes round the menu, Escape closes it, and an account link closes it with focus back on the button (REQ-ACC-070)', async ({
  page,
}) => {
  await page.goto(`${WEB_SIGNED_IN_URL}/`);
  const button = accountButton(page);
  await button.focus();
  await page.keyboard.press('Enter');
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await page.keyboard.press('Shift+Tab');
  await expect(signOut).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('link', { name: 'My submissions' }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(siteLinks(page)).toBeHidden();
  await expect(button).toBeFocused();

  for (const again of ['to the page', 'on the page already']) {
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(
      header(page).getByRole('link', { name: 'My profile' }),
      again,
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(siteLinks(page)).toBeHidden();
    await expect(button).toBeFocused();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/account`);
  }
});

test('Sign out in the menu signs out, clears what the share page kept, and closes the menu (REQ-ACC-011, REQ-ACC-070)', async ({
  page,
}) => {
  await page.goto(`${WEB_SIGNED_IN_URL}/about`);
  await accountButton(page).click();
  await page.evaluate(() =>
    sessionStorage.setItem('heisreal:share:user_e2efixture:new', '{}'),
  );
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(signIn(page)).toBeVisible();
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(sessionStorage).filter((k) =>
          k.startsWith('heisreal:share:'),
        ),
      ),
    )
    .toEqual([]);
});

test('a signed-in person who opens the menu before the page’s JavaScript arrives keeps it, with focus where it was (REQ-ACC-070)', async ({
  page,
  context,
}) => {
  await looksSignedIn(context, WEB_SIGNED_IN_URL);
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_next/static/**/*.js', async (route) => {
    await released;
    await route.continue();
  });
  await page.goto(`${WEB_SIGNED_IN_URL}/about`, { waitUntil: 'commit' });
  await page.locator('[data-mobile-nav] summary').click();
  const contact = siteLinks(page).getByRole('link', { name: 'Contact' });
  await contact.focus();
  release();
  await expect(accountButton(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('link', { name: 'My profile' })).toBeVisible();
  await expect(contact).toBeFocused();
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  for (const guess of [false, true])
    test(`the menu opens with the site’s links, ${guess ? 'also when the browser looks signed in' : 'signed out'} (REQ-ACC-070)`, async ({
      page,
      context,
      baseURL,
    }) => {
      if (guess) await looksSignedIn(context, baseURL ?? '');
      await page.goto('/about');
      const { beside } = await (async () => {
        const t = await box(theme(page));
        const m = await box(page.locator('[data-mobile-nav] summary'));
        return { beside: m.x - (t.x + t.width) };
      })();
      // Beside the one button, or leaving "Sign in" its room.
      if (guess) expect(beside).toBeCloseTo(4, 0);
      else expect(beside).toBeGreaterThan(44);
      await page.locator('[data-mobile-nav] summary').click();
      await expect(menuItems(page)).toHaveText([
        ...SITE_LINKS,
        'Share your story',
      ]);
      await expectNoHorizontalOverflow(page);
      await siteLinks(page).getByRole('link', { name: 'FAQs' }).click();
      await expect(page).toHaveURL(/\/faqs$/);
    });
});

for (const { text, name } of [
  { text: 'normal', name: SIGNED_IN_NAME },
  { text: 'normal', name: `${'a-very-long-address'.repeat(4)}@example.com` },
  { text: '200%', name: SIGNED_IN_NAME },
  { text: '200%', name: `${'a-very-long-address'.repeat(4)}@example.com` },
]) {
  test(`${text} text on the smallest phone, "${name.slice(0, 12)}…": the menu fits the screen, scrolls, and every item can be reached (REQ-LOOK-036, REQ-ACC-070)`, async ({
    page,
  }) => {
    if (text === '200%') await enlargeText(page);
    // Staff, with the longest menu; a page given another name never learns their role (useName).
    const staff = name === SIGNED_IN_NAME;
    if (staff) await useSession(page, 'admin-phone-small');
    else await useName(page, name);
    await page.goto(`${WEB_SIGNED_IN_URL}/`);
    await accountButton(page).click();
    await fontsLoaded(page);
    await expect(menuItems(page)).toHaveCount(staff ? 11 : 10);
    await expectNoHorizontalOverflow(page);
    const panel = page.locator('[data-mobile-nav] > div');
    const { y, height } = await box(panel);
    expect(y + height, 'the menu ends below the screen').toBeLessThanOrEqual(
      568.5,
    );
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
      'something is wider than the menu',
    ).toBe(0);
    await expectAllTargets(page);
    for (const item of await menuItems(page).all()) {
      await item.scrollIntoViewIfNeeded();
      // On the screen, with nothing over it.
      expect(
        await item.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(
            r.x + r.width / 2,
            r.y + r.height / 2,
          );
          return el.contains(at);
        }),
        `${await item.innerText()} can be pressed`,
      ).toBe(true);
    }
    // Past the end too: the menu keeps the swipe, so its button stays on the screen.
    const at = await box(panel);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 600);
    await expect
      .poll(() =>
        panel.evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
        ),
      )
      .toBeLessThan(1);
    await page.mouse.wheel(0, 600);
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => setTimeout(done, 200)),
        ),
    );
    expect(
      await page.evaluate(() => window.scrollY),
      'the page itself scrolled',
    ).toBe(0);
    // Opened again, it starts at the top.
    await page.keyboard.press('Escape');
    await accountButton(page).click();
    expect(await panel.evaluate((el) => el.scrollTop)).toBe(0);
  });
}

test('a phone turned sideways and back: the open menu closes at each turn, and focus stays in the header (REQ-ACC-070)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto(`${WEB_SIGNED_IN_URL}/`);
  await accountButton(page).click();
  await page
    .locator('[data-mobile-nav]')
    .getByRole('link', { name: 'My submissions' })
    .focus();
  await page.setViewportSize({ width: 700, height: 375 });
  await expect(page.getByRole('button', { name: /^Account: / })).toBeFocused();
  await expect(page.locator('[data-mobile-nav] > div')).toBeHidden();

  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Account' })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 700 });
  const menu = page.locator('[data-mobile-nav] > button');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 700, height: 375 });
  await expect(page.getByRole('dialog', { name: 'Account' })).toHaveCount(0);
});
