import { expect, type Locator, type Page, test } from './policy-watch';
import {
  accountButton,
  openAccountMenu,
  looksSignedIn,
  enlargeText,
  expectAllTargets,
  fontsLoaded,
  expectNoHorizontalOverflow,
  expectTarget,
} from './helpers';
import { BEHAVIOUR_DEVICES, SCREENSHOT_DEVICES } from './devices';
import { SIGNED_IN_NAME, WEB_SIGNED_IN_URL } from './servers';

// The header with its account controls, signed out (Sign in, a link to the sign-in page, the
// same with or without Clerk) and signed in (a
// 40-character name from the E2E_FIXTURES server: no Clerk session needed). On every device and
// in both schemes the action group stays on the first row, beside the logo, right-aligned:
// never wrapped under the navigation or pushed left, nothing wider than the screen, every
// target at least 44 px.

async function expectActionsOnFirstRow(page: Page) {
  const logo = page.getByRole('link', { name: 'He Is Real Today, home' });
  const actions = page.locator('[data-header-actions]');
  await expect(actions).toBeVisible();
  const [l, a] = [await logo.boundingBox(), await actions.boundingBox()];
  if (!l || !a) throw new Error('header parts not rendered');
  // Same row: the action group overlaps the logo's row vertically.
  expect(a.y, 'actions start below the logo row').toBeLessThan(l.y + l.height);
  expect(a.y + a.height, 'actions end above the logo row').toBeGreaterThan(l.y);
  // Right-aligned: the group ends at the header's right content edge.
  const contentRight = await page
    .locator('header > div')
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.right - parseFloat(getComputedStyle(el).paddingRight);
    });
  expect(
    Math.abs(contentRight - (a.x + a.width)),
    'actions are not right-aligned',
  ).toBeLessThanOrEqual(1);
  const width = page.viewportSize()?.width ?? 0;
  expect(a.x).toBeGreaterThanOrEqual(0);
  expect(a.x + a.width).toBeLessThanOrEqual(width);
  // Where the navigation shares the first row (wide screens), it ends before the actions.
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  if (await nav.isVisible()) {
    const n = await nav.boundingBox();
    if (n && n.y < l.y + l.height) {
      expect(
        n.x + n.width,
        'navigation runs into the actions',
      ).toBeLessThanOrEqual(a.x);
    }
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    test('signed in with a long name: the actions stay on the first row, right-aligned', async ({
      page,
    }, info) => {
      await page.goto(`${WEB_SIGNED_IN_URL}/`);
      // The design's compact control: avatar initial and first name; the full name is its
      // accessible name and in the panel it opens. On phones, the one menu button
      // (phone-header.e2e.ts).
      const account = accountButton(page);
      await expect(account).toBeVisible();
      // Before the checks, so a failing layout is on record too (on the 4 screenshot sizes).
      if (SCREENSHOT_DEVICES.includes(info.project.name))
        await page.screenshot({
          path: `test-output/e2e/screenshots/${info.project.name}/${scheme}-header-signed-in.jpg`,
          type: 'jpeg',
          scale: 'css',
          quality: 50,
        });
      await expectActionsOnFirstRow(page);
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);

      const panel = await openAccountMenu(page);
      await expect(panel).toContainText(`Signed in as ${SIGNED_IN_NAME}`);
      // Measured once the panel has finished opening: it zooms in from 95%, so mid-animation its
      // controls are briefly under 44 px.
      await panel.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((x) => x.finished)),
      );
      await expectTarget(page, panel.getByRole('button', { name: 'Sign out' }));
      for (const name of ['My submissions', 'My profile'])
        await expectTarget(page, panel.getByRole('link', { name }));
      await panel.evaluate((el) => el.scrollTo(0, 0));
      const box = await panel.boundingBox();
      const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
      expect(
        (box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width,
      ).toBe(true);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
        height + 0.5,
      );
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(account).toBeFocused();
    });

    test('signed out: the actions stay on the first row, right-aligned', async ({
      page,
    }) => {
      await page.goto('/');
      const signIn = page.getByRole('link', { name: 'Sign in' });
      await expect(signIn).toBeVisible();
      await expectActionsOnFirstRow(page);
      // As wide as its words; in the two-row header it fills the account's room (144 px).
      const width = page.viewportSize()?.width ?? 0;
      const { width: wide = 0 } = (await signIn.boundingBox()) ?? {};
      if (width >= 640 && width < 1280) expect(wide).toBeCloseTo(144, 0);
      else expect(wide).toBeLessThan(100);
      await expectNoHorizontalOverflow(page);
    });
  });
}

// From 640 px (phones have it in their one menu, phone-header.e2e.ts).
test('a link chosen in the account menu closes it, with focus back on its button (REQ-ACC-071)', async ({
  page,
}, info) => {
  test.skip(
    !['small-tablet-portrait', 'desktop-1280'].includes(info.project.name),
    'one two-row header and one of one row; the test sets the first’s width',
  );
  if (info.project.name !== 'desktop-1280')
    await page.setViewportSize({ width: 640, height: 960 });
  await page.goto(`${WEB_SIGNED_IN_URL}/`);
  for (const [name, path] of [
    ['My submissions', '/my-submissions'],
    ['My profile', '/account'],
    ['My profile', '/account'], // the page already open
  ]) {
    const panel = await openAccountMenu(page);
    await panel.getByRole('link', { name }).click();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}${path}`);
    await expect(panel).toHaveCount(0);
    await expect(accountButton(page)).toBeFocused();
  }
});

// From 640 px Share joins the first row, where there is least room for it: the actions fit beside
// the logo from the first pixel, also with a computer's scrollbar taking 15 px of the window.
// Playwright hides scrollbars, so that 15 px is padding here.
for (const [state, baseURL] of [
  ['signed out', undefined],
  ['signed in', WEB_SIGNED_IN_URL],
] as const) {
  test(`${state}: from 640 px the actions stay beside the logo, with or without a scrollbar (REQ-LOOK-036)`, async ({
    page,
  }, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop; the test sets its own widths',
    );
    const scrollbar = info.project.use.isMobile ? 0 : 15;
    await page.setViewportSize({ width: 640, height: 800 });
    await page.goto(`${baseURL ?? ''}/`);
    await page.addStyleTag({
      content: `body { padding-right: ${scrollbar}px; }`,
    });
    await expect(
      baseURL
        ? page.getByRole('button', { name: `Account: ${SIGNED_IN_NAME}` })
        : page.getByRole('link', { name: 'Sign in' }),
    ).toBeVisible();
    await fontsLoaded(page);
    for (const width of [640, 641, 656, 657, 767, 768]) {
      await page.setViewportSize({ width, height: 800 });
      await test.step(`${width} px`, async () => {
        await expectActionsOnFirstRow(page);
        await expectNoHorizontalOverflow(page);
        await expectAllTargets(page);
      });
    }
  });
}

// Nothing in the header moves when the account control arrives: the first paint shows a
// placeholder in its place (and that's all a visitor without JavaScript ever gets), then it
// resolves to "Sign in" or the signed-in control. Share and the theme toggle keep their places
// on every device, signed out and signed in with a long name.
for (const [state, baseURL, resolved] of [
  ['signed out', undefined, { role: 'link', name: 'Sign in' }],
  [
    'signed in',
    WEB_SIGNED_IN_URL,
    { role: 'button', name: new RegExp(`ccount: ${SIGNED_IN_NAME}$`) },
  ],
] as const) {
  test(`${state}: Share and the theme toggle don't move when the account control resolves`, async ({
    browser,
    page,
  }, info) => {
    const url = `${baseURL ?? ''}/`;
    const positions = async (p: Page) => {
      await p.evaluate(() => document.fonts.ready);
      const actions = p.locator('[data-header-actions]');
      const x = async (l: Locator) =>
        (await l.isVisible()) ? ((await l.boundingBox())?.x ?? null) : null;
      return {
        share: await x(actions.getByRole('link', { name: 'Share your story' })),
        theme: await x(actions.getByRole('button', { name: /theme/i })),
      };
    };
    const {
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      baseURL: base,
    } = info.project.use;
    const firstPaint = await browser.newContext({
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      baseURL: base,
      javaScriptEnabled: false,
    });
    // The browser Clerk signed in holds its cookie (phone-header.e2e.ts has it without).
    if (baseURL)
      for (const context of [firstPaint, page.context()])
        await looksSignedIn(context, baseURL);
    const before = await firstPaint.newPage();
    await before.goto(url);
    const placeholder = await positions(before);
    await firstPaint.close();

    await page.goto(url);
    await expect(
      page.getByRole(resolved.role, { name: resolved.name }),
    ).toBeVisible();
    const after = await positions(page);
    expect(after.theme, 'the theme toggle is shown').not.toBeNull();
    for (const part of ['share', 'theme'] as const) {
      if (after[part] === null) continue; // Share is in the menu below 640 px
      expect(
        Math.abs((after[part] ?? 0) - (placeholder[part] ?? -999)),
        `${part} moved`,
      ).toBeLessThanOrEqual(0.5);
    }
  });
}

// When the site's styles land on a header the browser had already styled without them
// (a first paint while the stylesheet streams in), nothing in the actions may animate its size:
// the Button's `transition-all` grew Share's padding and text over 150 ms, so Share slid up to
// 20 px and the first-paint test above failed about 1 run in 30 on desktop-1920. Here the styles
// are taken off and put back, and Share is measured at once, before any transition could end.
test("Share doesn't slide while the page's styles arrive (REQ-LOOK-036)", async ({
  page,
}, info) => {
  test.skip(
    (info.project.use.viewport?.width ?? 0) < 640,
    'Share is in the menu below 640 px',
  );
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  const moved = await page.evaluate(() => {
    const share = document.querySelector<HTMLElement>(
      '[data-header-actions] a[href="/share"]',
    );
    if (!share) return 'no Share';
    const x = () => share.getBoundingClientRect().x;
    const settled = x();
    const sheets = [...document.styleSheets];
    for (const sheet of sheets) sheet.disabled = true;
    x(); // the browser styles the header without the site's styles
    for (const sheet of sheets) sheet.disabled = false;
    return Math.abs(x() - settled);
  });
  expect(moved, 'Share moved').toBeLessThanOrEqual(0.5);
});

// The phone menu without JavaScript (a disclosure the browser opens itself): Menu opens it and
// its links work. 320 and 375 px.
test.describe('phone menu without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('Menu opens the links, and Stories is reachable', async ({
    page,
  }, info) => {
    test.skip(
      !['phone-320', 'iphone-se'].includes(info.project.name),
      '320 and 375 px',
    );
    await page.goto('/about');
    const nav = page.getByRole('navigation', { name: 'Menu' });
    await expect(nav).toBeHidden();
    await page
      .locator('[data-mobile-nav] summary', { hasText: 'Menu' })
      .click();
    await expect(nav).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await nav.getByRole('link', { name: 'Stories', exact: true }).click();
    await expect(page).toHaveURL(/\/stories$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

// With text at 200% on every device, signed out and signed in, every header control is on
// screen and none covers another, and the page neither scrolls sideways nor zooms out: the
// account slot's width must never push Share, the theme toggle or the menu off the screen
// (Codex review of #83; the tablets and landscape phones overflowed until the fix).
for (const [state, baseURL, resolved] of [
  ['signed out', undefined, { role: 'link', name: 'Sign in' }],
  [
    'signed in',
    WEB_SIGNED_IN_URL,
    { role: 'button', name: new RegExp(`ccount: ${SIGNED_IN_NAME}$`) },
  ],
] as const) {
  test(`200% text, ${state}: every header control is on screen (REQ-LOOK-036, REQ-LOOK-039)`, async ({
    page,
  }) => {
    await enlargeText(page);
    await page.goto(`${baseURL ?? ''}/`);
    await expect(
      page.getByRole(resolved.role, { name: resolved.name }),
    ).toBeVisible();
    // Measured in the site's own font (DM Sans swaps in when it arrives).
    await fontsLoaded(page);
    const header = page.getByRole('banner');
    const width = page.viewportSize()?.width ?? 0;
    // At 200% the phone header stays until 1164 px; Share is in its menu, not in the header.
    const phone = width < 1164;
    const controls = {
      home: header.getByRole('link', { name: 'He Is Real Today, home' }),
      theme: header.getByRole('button', { name: /theme/i }),
      account: header.getByRole(resolved.role, { name: resolved.name }),
      ...(phone
        ? // Signed in, the menu button is the account's too.
          baseURL
          ? {}
          : { menu: header.getByRole('button', { name: 'Menu' }) }
        : {
            share: header
              .locator('[data-header-actions]')
              .getByRole('link', { name: 'Share your story' }),
          }),
    };
    type Box = { x: number; y: number; width: number; height: number };
    const boxes: [string, Box][] = [];
    for (const [name, control] of Object.entries(controls)) {
      await expect(control, `${name} is shown`).toBeVisible();
      await expectTarget(page, control);
      const box = await control.boundingBox();
      if (!box) throw new Error(`${name} not rendered`);
      expect(box.x, `${name} starts off screen`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${name} ends off screen`).toBeLessThanOrEqual(
        width,
      );
      boxes.push([name, box]);
    }
    // In the wide header the main links are there too: none may run over the logo or the
    // actions (at 1280 px the links once ran over the logo).
    if (!phone)
      for (const link of await header
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('link')
        .all()) {
        const box = await link.boundingBox();
        if (box) boxes.push([`the ${await link.innerText()} link`, box]);
      }
    // None covers another (they may wrap onto more rows).
    const overlap = (a: Box, b: Box) =>
      Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 &&
      Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;
    for (const [i, [a, boxA]] of boxes.entries())
      for (const [b, boxB] of boxes.slice(i + 1))
        expect(overlap(boxA, boxB), `${a} covers ${b}`).toBe(false);
    await expectNoHorizontalOverflow(page);
  });
}

// A visitor who opens the phone menu while the page's JavaScript is still loading keeps it:
// when React takes over, the menu is still open and focus is still on the link they were on
// (Codex review of #83).
test('the phone menu stays open, focus where it was, when JavaScript arrives', async ({
  page,
}, info) => {
  test.skip(
    !['phone-320', 'iphone-se'].includes(info.project.name),
    '320 and 375 px',
  );
  // The page's scripts wait until released.
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route('**/_next/static/**/*.js', async (route) => {
    held++;
    await released;
    await route.continue();
  });
  await page.goto('/about', { waitUntil: 'commit' });
  const summary = page.locator('[data-mobile-nav] summary', {
    hasText: 'Menu',
  });
  await summary.click();
  const nav = page.getByRole('navigation', { name: 'Menu' });
  const stories = nav.getByRole('link', { name: 'Stories', exact: true });
  await stories.focus();
  await expect(stories).toBeFocused();
  expect(held, 'no JavaScript was held back').toBeGreaterThan(0);

  release();
  // React has taken over: the menu button replaces the disclosure.
  const button = page.getByRole('button', { name: 'Menu' });
  await expect(button).toBeVisible();
  await expect(page.locator('[data-mobile-nav] summary')).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(nav).toBeVisible();
  await expect(stories).toBeFocused();
  // And it behaves as the button's menu: Escape closes it and focus returns to the button.
  await page.keyboard.press('Escape');
  await expect(nav).toBeHidden();
  await expect(button).toBeFocused();
});

// A tap on Menu at the moment React takes over opens the menu too. React looks at the
// disclosure, then swaps in the button; a tap between the two opened the disclosure just before
// it was replaced, and the button's menu started shut. The tap here comes at the last moment of
// that gap, every time: as the disclosure is taken off the page, its summary is tapped first.
test('a tap on Menu just as JavaScript arrives opens the phone menu', async ({
  page,
}, info) => {
  test.skip(
    !['phone-320', 'iphone-se'].includes(info.project.name),
    '320 and 375 px',
  );
  await page.addInitScript(() => {
    // Every click on the disclosure's summary is counted: the test needs exactly one.
    const counted = window as Window & { menuTaps?: number };
    counted.menuTaps = 0;
    document.addEventListener(
      'click',
      (e) => {
        if ((e.target as Element).closest('[data-mobile-nav] summary'))
          counted.menuTaps = (counted.menuTaps ?? 0) + 1;
      },
      true,
    );
    const remove = Node.prototype.removeChild;
    let tapped = false;
    Node.prototype.removeChild = function <T extends Node>(
      this: Node,
      child: T,
    ): T {
      if (
        !tapped &&
        child instanceof HTMLDetailsElement &&
        child.matches('[data-mobile-nav]')
      ) {
        tapped = true;
        child.querySelector('summary')?.click();
      }
      return remove.call(this, child) as T;
    };
  });
  await page.goto('/about');
  const button = page.getByRole('button', { name: 'Menu' });
  await expect(button).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as Window & { menuTaps?: number }).menuTaps,
    ),
    'taps on Menu',
  ).toBe(1);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('navigation', { name: 'Menu' })).toBeVisible();
});
