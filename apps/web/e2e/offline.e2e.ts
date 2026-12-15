import { expect, type Locator, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow, shots } from './helpers';
import { WEB_SIGNED_IN_URL } from './servers';
import {
  FAKE_MEDIA,
  frame,
  heartOnThisDevice,
  imitate,
  person,
  toUpload,
} from './recorder';

// While the browser says it is offline (DH2, Joel 2026-12-12), a quiet "You’re offline." line
// at the bottom of every page, gone when it says it is back; nothing else on the page changes.
// Playwright's offline switch sets the browser's `navigator.onLine` and fires its `offline` and
// `online` events. The share flow's save status while offline is in share.e2e.ts.

// The browser's fake camera and microphone, for the phone recorder's test.
test.use(FAKE_MEDIA);

const line = (page: Page) => page.locator('[data-offline-line]');

/**
 * The control takes a press: the element at its centre is the control or inside it, and
 * Playwright's trial click (which checks the same, without pressing) passes.
 */
async function expectTakesPresses(control: Locator) {
  const hit = await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    return at !== null && el.contains(at);
  });
  expect(hit, 'the element at its centre is the control').toBe(true);
  await control.click({ trial: true, timeout: 2_000 });
}

/**
 * Nothing covers the control and it takes a press: it is wholly on screen and clear of the
 * offline line's box (the line takes no presses, so the hit tests below can't see it), the
 * element at its centre is the control or inside it, and Playwright's trial click (which checks
 * the same, without pressing) passes.
 */
async function expectUncovered(page: Page, control: Locator) {
  await expect(control).toBeInViewport({ ratio: 1 });
  const box = (await control.boundingBox())!;
  const notice = (await line(page).locator('> div').boundingBox())!;
  expect(box.y + box.height, 'above the offline line').toBeLessThanOrEqual(
    notice.y,
  );
  await expectTakesPresses(control);
}

/** Scrolled to the very end, at once (the site scrolls smoothly, which would take time). */
async function scrollToEnd(page: Page) {
  await page.evaluate(() =>
    window.scrollTo({
      top: document.documentElement.scrollHeight,
      behavior: 'instant',
    }),
  );
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    test('the offline line fits the screen at the bottom, and the page still fits (REQ-ERR-046)', async ({
      context,
      page,
    }, info) => {
      await page.goto('/stories');
      await context.setOffline(true);
      const notice = line(page).getByText('You’re offline.');
      await expect(notice).toBeVisible();
      // On screen, at its bottom, inside its width.
      const box = await notice.boundingBox();
      const viewport = page.viewportSize();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
      expect(box!.y).toBeGreaterThan(viewport!.height / 2);
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'offline');
    });
  });
}

test('scrolled to the end with the offline line showing, the footer’s links are above it and take presses (REQ-ERR-046)', async ({
  context,
  page,
}) => {
  // A page whose length doesn't change at its end (the story list loads more there).
  await page.goto('/about');
  await context.setOffline(true);
  await expect(line(page)).toHaveText('You’re offline.');
  await scrollToEnd(page);
  const footer = page.locator('footer');
  for (const name of ['Privacy notice', 'Terms'])
    await expectUncovered(
      page,
      footer.getByRole('link', { name, exact: true }),
    );
});

test('signed in, the offer to add this device’s hearts sits above the offline line, and its buttons take presses (REQ-ERR-046)', async ({
  context,
  page,
}, info) => {
  // This test's own session at the stub api-user, and a public story hearted on this device.
  const session =
    `offline-hearts-${info.project.name}-r${info.repeatEachIndex}-t${info.retry}`
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-');
  await page.addInitScript((s) => {
    window.localStorage.setItem('e2e-session', s);
  }, session);
  await heartOnThisDevice(page);
  await page.goto(`${WEB_SIGNED_IN_URL}/about`);
  const prompt = page.locator('[data-device-hearts-prompt]');
  await expect(prompt).toBeVisible();
  // The gap between the offer and the line under it, in every frame from here with the line there.
  const gaps = await prompt.evaluateHandle((el) => {
    const seen: number[] = [];
    const look = () => {
      const offer = el.querySelector(':scope > div');
      const notice = document.querySelector('[data-offline-line] > div');
      if (offer && notice)
        seen.push(
          notice.getBoundingClientRect().top -
            offer.getBoundingClientRect().bottom,
        );
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    return seen;
  });
  await context.setOffline(true);
  await expect(line(page)).toHaveText('You’re offline.');
  await scrollToEnd(page);
  const offer = await prompt.locator('> div').boundingBox();
  const notice = await line(page).locator('> div').boundingBox();
  expect(offer!.y + offer!.height).toBeLessThanOrEqual(notice!.y);
  // Nor did it cover the line for a moment before.
  const seen = await gaps.evaluate((all) => all);
  expect(seen.length, 'frames with the offline line').toBeGreaterThan(0);
  expect(Math.min(...seen), 'the smallest gap').toBeGreaterThanOrEqual(0);
  for (const name of ['Not now', 'Add'])
    await expectUncovered(
      page,
      prompt.getByRole('button', { name, exact: true }),
    );
  await expectNoHorizontalOverflow(page);
});

test.describe('the phone recorder', () => {
  test('on a phone, with the hearts offer waiting, the full-screen recorder’s Back and Record take presses, online and offline (REQ-ERR-046)', async ({
    context,
    page,
    request,
  }, info) => {
    test.skip(
      info.project.name !== 'phone-320',
      'the recorder fills the screen on phones only; the smallest one',
    );
    await person(page, request);
    await heartOnThisDevice(page);
    await imitate(page);
    await toUpload(page);
    await expect(page.locator('[data-device-hearts-prompt]')).toBeVisible();
    await page.getByRole('button', { name: 'Record now' }).click();
    await page.getByRole('button', { name: 'Turn on camera' }).click();
    const back = frame(page).getByRole('button', { name: 'Back' });
    const record = page.getByRole('button', { name: 'Record', exact: true });
    await expect(record).toBeEnabled();
    for (const control of [back, record]) await expectTakesPresses(control);
    // The offline line shows over the recorder and takes no presses.
    await context.setOffline(true);
    await expect(line(page)).toHaveText('You’re offline.');
    await expect(line(page)).toBeInViewport();
    for (const control of [back, record]) await expectTakesPresses(control);
  });
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('going offline shows the line, with no reference and nothing greyed out, and coming back removes it (REQ-ERR-046)', async ({
    context,
    page,
  }) => {
    await page.goto('/');
    await expect(line(page)).toBeEmpty();
    await expect(line(page)).toHaveAttribute('role', 'status');
    const greyed = page.locator('button:disabled, [aria-disabled="true"]');
    const greyedOnline = await greyed.count();
    await context.setOffline(true);
    await expect(line(page)).toHaveText('You’re offline.');
    // Nothing failed on our side: no reference.
    await expect(line(page).locator('[data-reference-value]')).toHaveCount(0);
    // Nothing else changes: the page's buttons and links stay as they are.
    await expect(greyed).toHaveCount(greyedOnline);
    await context.setOffline(false);
    await expect(line(page)).toBeEmpty();
  });

  test('a page opened while the browser already says it is offline shows the line at once (REQ-ERR-046)', async ({
    page,
  }) => {
    // Offline before the page's script runs; a real offline load can't fetch the page at all,
    // so only the browser's word is changed here.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'onLine', {
        configurable: true,
        get: () => false,
      });
    });
    await page.goto('/');
    await expect(line(page)).toHaveText('You’re offline.');
    await page.evaluate(() => {
      Object.defineProperty(Navigator.prototype, 'onLine', {
        configurable: true,
        get: () => true,
      });
      window.dispatchEvent(new Event('online'));
    });
    await expect(line(page)).toBeEmpty();
  });
});
