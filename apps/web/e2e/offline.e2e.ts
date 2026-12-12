import { expect, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow, shots } from './helpers';

// While the browser says it is offline (DH2, Joel 2026-12-12), a quiet "You’re offline." line
// at the bottom of every page, gone when it says it is back; nothing else on the page changes.
// Playwright's offline switch sets the browser's `navigator.onLine` and fires its `offline` and
// `online` events. The share flow's save status while offline is in share.e2e.ts.

const line = (page: import('@playwright/test').Page) =>
  page.locator('[data-offline-line]');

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
