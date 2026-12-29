import { expect, type Page } from '@heisreal/policy-watch';

// A moderator's decisions in the real /moderation page, for a page signed in with
// signInAsStaff. Each returns when the decision was pressed, and is done when the page says so.

/** Approves the story; fails with the page's own words when the site refuses. */
export async function approve(page: Page, storyId: string): Promise<Date> {
  const decisions = await openReview(page, storyId);
  const button = decisions.getByRole('button', {
    name: 'Approve',
    exact: true,
  });
  await expect(button).toBeEnabled();
  const at = new Date();
  await button.click();
  await expectDone(page, 'Approved. It’s on the site now.');
  return at;
}

/**
 * Approves the story as an Admin before its upload link has ended: Approve is refused with the
 * wait, and Approve anyway skips it (REQ-MOD-092, MA4 D). Every other check still applies.
 */
export async function approveAnyway(
  page: Page,
  storyId: string,
): Promise<Date> {
  const decisions = await openReview(page, storyId);
  await decisions.getByRole('button', { name: 'Approve', exact: true }).click();
  const anyway = page.getByRole('button', { name: 'Approve anyway' });
  await expect(anyway).toBeVisible({ timeout: 30_000 });
  const at = new Date();
  await anyway.click();
  await expectDone(page, 'Approved. It’s on the site now.');
  return at;
}

/** Takes the published story down (Hide), with a reason. */
export async function takeDown(page: Page, storyId: string): Promise<Date> {
  const decisions = await openReview(page, storyId);
  const button = decisions.getByRole('button', {
    name: 'Take down',
    exact: true,
  });
  await button.click();
  await page
    .getByLabel('Why it’s being taken down')
    .fill('An automated test took this dummy story down.');
  const at = new Date();
  await button.click();
  await expectDone(
    page,
    'Taken down. It stays off the site until a moderator shows it again.',
  );
  return at;
}

async function openReview(page: Page, storyId: string) {
  await page.goto(`/moderation/${encodeURIComponent(storyId)}`);
  return page.locator('[data-decisions]');
}

async function expectDone(page: Page, words: string) {
  await expect(
    page
      .locator('[data-review-notice]')
      .or(page.locator('[data-decision-refused]')),
  ).toHaveText(words, { timeout: 30_000 });
}
