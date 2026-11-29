import { expect, type Page, test } from '@playwright/test';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow } from './helpers';

// The privacy-notice banner (PB-1 and PB-2), for every visitor: this browser
// keeps the newest privacy-notice version it has shown; a newer one shows "Our privacy notice has
// changed". The stub api-public-read's privacy notice is at version 1 (legal-fixtures.mjs).

const KEY = 'heisreal:privacy-notice-seen';
const LATEST = '1';
const banner = (page: Page) => page.locator('[data-privacy-banner]');
const kept = (page: Page) =>
  page.evaluate((key) => window.localStorage.getItem(key), KEY);

/** This browser showed version 0 before (set once, not on every page load). */
async function seenOlder(page: Page) {
  await page.addInitScript((key) => {
    if (window.sessionStorage.getItem('e2e-privacy-seeded')) return;
    window.sessionStorage.setItem('e2e-privacy-seeded', '1');
    window.localStorage.setItem(key, '0');
  }, KEY);
}

test('the banner fits the screen, with 44 px buttons', async ({ page }) => {
  await seenOlder(page);
  await page.goto('/faqs');
  await expect(banner(page)).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('a first visit shows no banner and keeps the latest version (REQ-CON-049)', async ({
    page,
  }) => {
    await page.goto('/faqs');
    await expect.poll(() => kept(page)).toBe(LATEST);
    await expect(banner(page)).toHaveCount(0);
    await page.goto('/about');
    await expect(page.locator('main')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('after a newer version, OK stops the banner for good (REQ-CON-048, REQ-CON-049)', async ({
    page,
  }) => {
    await seenOlder(page);
    await page.goto('/faqs');
    const shown = banner(page);
    await expect(
      shown.getByRole('heading', { name: 'Our privacy notice has changed' }),
    ).toBeVisible();
    await expect(
      shown.getByRole('link', { name: 'Read what’s changed' }),
    ).toHaveAttribute('href', '/privacy');
    expect(await kept(page)).toBe('0');

    await shown.getByRole('button', { name: 'OK' }).click();
    await expect(banner(page)).toHaveCount(0);
    expect(await kept(page)).toBe(LATEST);
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('"Read what’s changed" opens the privacy notice and stops the banner (REQ-CON-049)', async ({
    page,
  }) => {
    await seenOlder(page);
    await page.goto('/faqs');
    await banner(page)
      .getByRole('link', { name: 'Read what’s changed' })
      .click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.locator('[data-legal-version]')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    expect(await kept(page)).toBe(LATEST);
    await page.goto('/faqs');
    await expect(page.locator('main')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('the footer link to the privacy notice (no full page load) keeps the version it shows (REQ-CON-049)', async ({
    page,
  }) => {
    await seenOlder(page);
    await page.goto('/faqs');
    await expect(banner(page)).toBeVisible();
    // Marks this document: a full page load would drop it.
    await page.evaluate(() => {
      (window as unknown as { e2eSamePage: boolean }).e2eSamePage = true;
    });
    await page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'Privacy notice', exact: true })
      .click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.locator('[data-legal-version="1"]')).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { e2eSamePage?: boolean }).e2eSamePage,
      ),
    ).toBe(true);
    await expect.poll(() => kept(page)).toBe(LATEST);
    await expect(banner(page)).toHaveCount(0);
  });

  test('opening the privacy notice directly stops the banner (REQ-CON-049)', async ({
    page,
  }) => {
    await seenOlder(page);
    await page.goto('/privacy');
    await expect(page.locator('[data-legal-version]')).toBeVisible();
    await expect.poll(() => kept(page)).toBe(LATEST);
    await expect(banner(page)).toHaveCount(0);
    await page.goto('/faqs');
    await expect(page.locator('main')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });
});
