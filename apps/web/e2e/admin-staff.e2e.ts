import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  chooseOption,
  expectAllTargets,
  expectChosen,
  expectNoHorizontalOverflow,
  withReference,
  failWith,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { WEB_SIGNED_IN_URL } from './servers';

// /admin/staff: an Admin sees the staff list, adds an
// @heisreal.today email as a Moderator, makes them an Admin and removes them; the last Admin can't
// be removed. A Moderator reads the same list and can change nothing. The page fits
// every device; the behaviour runs on one phone and one desktop. The stub api-admin
// (stub-api-user.mjs) keeps each test's list apart by its session.

async function useSession(page: Page, session: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}
const admin = () => `admin-${randomUUID().slice(0, 8)}`;
const moderator = () => `moderator-${randomUUID().slice(0, 8)}`;
const member = (page: Page, email: string) =>
  page.locator(`[data-staff-member="${email}"]`);

test('/admin/staff fits with 44 px targets', async ({ page }) => {
  await useSession(page, admin());
  await page.goto(`${WEB_SIGNED_IN_URL}/admin/staff`);
  await expect(member(page, 'joel@heisreal.today')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
});

test('a Moderator’s /admin/staff fits with 44 px targets', async ({ page }) => {
  await useSession(page, moderator());
  await page.goto(`${WEB_SIGNED_IN_URL}/admin/staff`);
  await expect(member(page, 'joel@heisreal.today')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
});

test.describe('/admin/staff', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('an admin adds someone as a Moderator, makes them an Admin, then removes them (REQ-ADM-030, REQ-ACC-020, REQ-ACC-021, REQ-ACC-022, REQ-ACC-057, REQ-ACC-065, REQ-ACC-066)', async ({
    page,
  }) => {
    await useSession(page, admin());
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/staff`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Staff' }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText(
      'A change takes effect within about a minute',
    );
    await expect(page.getByRole('main')).toContainText(
      'Baseline admins come back as admins on the next deploy',
    );
    await expect(member(page, 'joel@heisreal.today')).toContainText(
      'Baseline admin. Added by the deploy',
    );

    await expect(page.getByRole('main')).toContainText(
      'They create an account with that address first, then you add them here.',
    );
    await expect(
      page.getByText('Only an Admin can change the staff list.'),
    ).toHaveCount(0);

    // Only @heisreal.today: refused on the page, nothing added.
    await page.getByLabel('Email').fill('ann@example.com');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(
      page.getByText('Enter an @heisreal.today email address.'),
    ).toBeVisible();
    await expect(member(page, 'ann@example.com')).toHaveCount(0);

    // S-7: no account with that email yet, so nothing is added.
    await page.getByLabel('Email').fill('nobody@heisreal.today');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.locator('[data-staff-status="error"]')).toHaveText(
      'Ask them to create an account first, then add them.',
    );
    await expect(member(page, 'nobody@heisreal.today')).toHaveCount(0);

    await page.getByLabel('Email').fill('Ann@heisreal.today');
    await chooseOption(
      page.getByRole('combobox', { name: 'Role', exact: true }),
      'Moderator',
    );
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.locator('[data-staff-status="done"]')).toHaveText(
      'ann@heisreal.today is now a Moderator.',
    );
    const ann = member(page, 'ann@heisreal.today');
    await expect(ann).toContainText('Added by e2e-admin@heisreal.today');
    const role = page.getByLabel('Role for ann@heisreal.today');
    await expectChosen(role, 'Moderator');

    await chooseOption(role, 'Admin');
    await expect(page.locator('[data-staff-status="done"]')).toHaveText(
      'ann@heisreal.today is now an Admin.',
    );
    await page.reload();
    await expectChosen(page.getByLabel('Role for ann@heisreal.today'), 'Admin');

    // From the keyboard: Escape closes the step and focus goes back to Remove.
    const removeAnn = page.getByRole('button', {
      name: 'Remove ann@heisreal.today',
    });
    await removeAnn.focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(removeAnn).toBeFocused();
    await removeAnn.click();
    await expect(confirm).toHaveAccessibleName(
      'Remove ann@heisreal.today from the staff?',
    );
    await expect(confirm).toHaveAccessibleDescription('They become a User.');
    await confirm.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.locator('[data-staff-status="done"]')).toHaveText(
      'ann@heisreal.today is no longer staff.',
    );
    await expect(member(page, 'ann@heisreal.today')).toHaveCount(0);
  });

  test('the last Admin can’t be removed (REQ-ACC-025)', async ({ page }) => {
    await useSession(page, admin());
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/staff`);
    const remove = async (email: string) => {
      await page.getByRole('button', { name: `Remove ${email}` }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Yes, remove' })
        .click();
    };
    await remove('info@heisreal.today');
    await expect(member(page, 'info@heisreal.today')).toHaveCount(0);
    await remove('joel@heisreal.today');
    await expect(page.locator('[data-staff-status="error"]')).toHaveText(
      'There must always be at least one admin. Make someone else an admin first.',
    );
    await expect(member(page, 'joel@heisreal.today')).toBeVisible();
  });

  test('a failed load and a failed save each say what failed and why (REQ-ERR-051, REQ-ACC-026)', async ({
    page,
  }) => {
    await useSession(page, admin());
    const list = '**/v1/admin/staff';
    const answer = (problem: { status: number; [field: string]: unknown }) => ({
      status: problem.status,
      contentType: 'application/problem+json',
      headers: {
        'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
      },
      body: JSON.stringify({ type: 'about:blank', ...problem }),
    });
    await page.route(list, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            answer({
              title: 'Internal server error',
              status: 500,
              cause: 'TypeError: rows is not iterable',
            }),
          )
        : route.fallback(),
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/staff`);
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(
      withReference(
        'The staff list couldn’t be loaded. TypeError: rows is not iterable. Internal server error (500)',
      ),
    );

    await page.unroute(list);
    await page.route(`${list}/*`, (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill(
            answer({
              title: 'Bad gateway',
              status: 502,
              code: 'clerk_unavailable',
              detail: 'The role couldn’t be changed in Clerk.',
              cause: 'Clerk PATCH answered 503',
            }),
          )
        : route.fallback(),
    );
    await page.reload();
    await page.getByLabel('Email').fill('ann@heisreal.today');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.locator('[data-staff-status="error"]')).toHaveText(
      withReference(
        'The role couldn’t be changed in Clerk. Clerk PATCH answered 503. clerk_unavailable (502)',
      ),
    );
  });

  test('a change that fails names no email, and its error stays when the list then can’t be read (REQ-ERR-032, REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, admin());
    const list = '**/v1/admin/staff';
    const broken = {
      title: 'Internal server error',
      status: 500,
      cause: 'TypeError: it broke',
    };
    const why = 'TypeError: it broke. Internal server error (500)';
    await failWith(page, `${list}/**`, broken);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/staff`);
    const error = page.locator('[data-staff-status="error"]');
    await page.getByLabel('Email').fill('ann@heisreal.today');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(error).toHaveText(
      withReference(`The person couldn’t be added to the staff. ${why}`),
    );
    await chooseOption(
      page.getByLabel('Role for info@heisreal.today'),
      'Moderator',
    );
    await expect(error).toHaveText(
      withReference(`The role couldn’t be changed. ${why}`),
    );

    // The list is read again after a change; when that fails too, the change's error stays.
    const request = page.waitForRequest(
      (r) => r.url().includes('/v1/admin/staff/') && r.method() === 'DELETE',
    );
    await failWith(page, list, broken, 'GET');
    await page
      .getByRole('button', { name: 'Remove info@heisreal.today' })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Yes, remove' })
      .click();
    const sent = sentReference(await request);
    await expect(
      page.getByRole('main').getByText('The staff list couldn’t be loaded.'),
    ).toBeVisible();
    await expect(error).toHaveText(
      withReference(`The person couldn’t be removed from the staff. ${why}`),
    );
    expect(await shownReference(error)).toBe(sent);
  });

  test('a Moderator reads the staff list and can change nothing (REQ-ACC-020, REQ-ACC-057, REQ-ACC-065, REQ-ACC-072)', async ({
    page,
  }) => {
    await useSession(page, moderator());
    await page.goto(`${WEB_SIGNED_IN_URL}/admin`);
    await page
      .getByRole('navigation', { name: 'Admin pages' })
      .getByRole('link', { name: 'Staff' })
      .click();
    await expect(member(page, 'joel@heisreal.today')).toContainText(
      'Baseline admin. Added by the deploy on 11 November 2026.',
    );
    await expect(
      member(page, 'joel@heisreal.today').getByText('Admin', { exact: true }),
    ).toBeVisible();
    const mia = member(page, 'mia@heisreal.today');
    await expect(mia).toContainText(
      'Added by joel@heisreal.today on 11 November 2026.',
    );
    await expect(mia.getByText('Moderator', { exact: true })).toBeVisible();

    const main = page.getByRole('main');
    await expect(
      main.getByText('Only an Admin can change the staff list.'),
    ).toBeVisible();
    await expect(main).not.toContainText('create an account');
    for (const control of ['button', 'combobox', 'textbox', 'form'] as const)
      await expect(main.getByRole(control), control).toHaveCount(0);
  });

  test('a Moderator is refused themes, limits, legal texts, Get ready texts and the block list (REQ-MOD-018)', async ({
    page,
  }) => {
    await useSession(page, moderator());
    for (const path of [
      '/admin/themes',
      '/admin/limits',
      '/admin/consent',
      '/admin/get-ready',
      '/admin/block-list',
    ]) {
      await page.goto(`${WEB_SIGNED_IN_URL}${path}`);
      await expect(page.locator('[data-admin-refused]'), path).toHaveText(
        'This page is for admins.',
      );
    }
    const nav = page.getByRole('navigation', { name: 'Admin pages' });
    await expect(nav.getByRole('link')).toHaveText([
      'Moderation',
      'AI check',
      'AI Test Dataset',
      'Staff',
    ]);
  });
});
