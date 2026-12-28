import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  failWith,
  withReference,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { WEB_SIGNED_IN_URL } from './servers';

// /admin/block-list (Joel 2026-11-11): an Admin sees the blocked emails and IP
// addresses, blocks an email and an address (with or without a note, Joel
// 2026-11-22), is told when one was already blocked, changes a note and unblocks them; Moderators are refused. The page
// fits every device; the behaviour runs on one phone and one desktop. The stub api-admin
// (stub-api-user.mjs) keeps each test's list apart by its session.

async function useSession(page: Page, session: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}
const admin = () => `admin-${randomUUID().slice(0, 8)}`;
const entry = (page: Page, value: string) =>
  page.locator(`[data-blocked="${value}"]`);
const status = (page: Page, kind: 'done' | 'error') =>
  page.locator(`[data-block-status="${kind}"]`);

test('/admin/block-list fits with 44 px targets', async ({ page }) => {
  await useSession(page, admin());
  await page.goto(`${WEB_SIGNED_IN_URL}/admin/block-list`);
  await expect(entry(page, 'spammer@example.com')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
});

test.describe('/admin/block-list', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('an admin blocks an email and an IP address, then unblocks them (REQ-ADM-031, REQ-ACC-030, REQ-ACC-033, REQ-ACC-034, REQ-ACC-036, REQ-ACC-037, REQ-ACC-038, REQ-ACC-039, REQ-ACC-067)', async ({
    page,
  }) => {
    await useSession(page, admin());
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/block-list`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Block list' }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText(
      'A block stays until you remove it, even if the account is deleted.',
    );
    await expect(entry(page, 'spammer@example.com')).toContainText(
      'Blocked by joel@heisreal.today on 11 November 2026.',
    );
    await expect(
      entry(page, 'spammer@example.com').locator('[data-block-note]'),
    ).toHaveText('Advert stories, 11 Nov.');
    await expect(page.getByText('No IP addresses are blocked.')).toBeVisible();

    const emails = page.getByRole('region', { name: 'Emails' });
    await emails
      .getByLabel('Email', { exact: true })
      .fill('Abuser@Example.com');
    await expect(emails.getByLabel('Why is it blocked?')).toHaveAttribute(
      'placeholder',
      'Note the reason, so other Admins know why.',
    );
    await emails
      .getByLabel('Why is it blocked?')
      .fill('  Threats in two stories, 18 Nov.  ');
    await emails.getByRole('button', { name: 'Block', exact: true }).click();
    await expect(status(page, 'done')).toHaveText(
      'Abuser@Example.com is blocked.',
    );
    await expect(entry(page, 'abuser@example.com')).toContainText(
      'Blocked by e2e-admin@heisreal.today',
    );
    await expect(
      entry(page, 'abuser@example.com').locator('[data-block-note]'),
    ).toHaveText('Threats in two stories, 18 Nov.');
    await expect(emails.getByLabel('Email', { exact: true })).toHaveValue('');
    await expect(emails.getByLabel('Why is it blocked?')).toHaveValue('');

    // Already on the list: the page says so, and the entry keeps its first note.
    await emails
      .getByLabel('Email', { exact: true })
      .fill('spammer@example.com');
    await emails.getByLabel('Why is it blocked?').fill('Something else.');
    await emails.getByRole('button', { name: 'Block', exact: true }).click();
    await expect(status(page, 'done')).toHaveText(
      'spammer@example.com was already blocked. Its note was not changed.',
    );
    await expect(
      entry(page, 'spammer@example.com').locator('[data-block-note]'),
    ).toHaveText('Advert stories, 11 Nov.');

    // Not an address: refused, nothing added.
    const ips = page.getByRole('region', { name: 'IP addresses' });
    await ips.getByLabel('IP address', { exact: true }).fill('not an address');
    await ips.getByRole('button', { name: 'Block', exact: true }).click();
    await expect(status(page, 'error')).toHaveText(
      'Enter an IP address, like 203.0.113.7 or 2001:db8::1.',
    );
    await ips
      .getByLabel('IP address', { exact: true })
      .fill('2001:DB8:0:0:0:0:0:1');
    await ips.getByRole('button', { name: 'Block', exact: true }).click();
    // No note (a fast ban wave): "No note yet", filled in later with Edit note.
    const ipEntry = entry(page, '2001:db8::1');
    await expect(ipEntry.locator('[data-block-note-empty]')).toHaveText(
      'No note yet',
    );
    await page
      .getByRole('button', { name: 'Edit note on 2001:db8::1' })
      .click();
    // The limit counts characters as api-admin does: 500 emoji fit, 501 don't.
    const box = ipEntry.getByLabel('Why is it blocked?');
    await box.fill('🙂'.repeat(501));
    await expect(
      ipEntry.getByText('Keep the note to 500 characters or fewer.'),
    ).toBeVisible();
    await box.fill('🙂'.repeat(500));
    await expect(ipEntry.getByText('500 / 500 characters')).toBeVisible();
    await expect(
      ipEntry.getByText('Keep the note to 500 characters or fewer.'),
    ).toHaveCount(0);
    await box.fill('Same sender again.');
    await ipEntry.getByRole('button', { name: 'Save' }).click();
    await expect(status(page, 'done')).toHaveText(
      'The note on 2001:db8::1 is saved.',
    );
    await expect(ipEntry.locator('[data-block-note]')).toHaveText(
      'Same sender again.',
    );

    await page.reload();
    await expect(entry(page, 'abuser@example.com')).toBeVisible();
    await page
      .getByRole('button', { name: 'Unblock abuser@example.com' })
      .click();
    await expect(status(page, 'done')).toHaveText(
      'abuser@example.com is no longer blocked.',
    );
    await expect(entry(page, 'abuser@example.com')).toHaveCount(0);
    await page.getByRole('button', { name: 'Unblock 2001:db8::1' }).click();
    await expect(entry(page, '2001:db8::1')).toHaveCount(0);
  });

  test('a change that fails names no email or IP address, and its error stays when the list then can’t be read (REQ-ERR-032, REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, admin());
    const list = '**/v1/admin/block-list';
    const broken = {
      title: 'Internal server error',
      status: 500,
      cause: 'TypeError: it broke',
    };
    const why = 'TypeError: it broke. Internal server error (500)';
    await failWith(page, `${list}/**`, broken);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/block-list`);
    const failed = async (what: string) =>
      expect(status(page, 'error')).toHaveText(withReference(`${what} ${why}`));
    const ips = page.getByRole('region', { name: 'IP addresses' });
    await ips.getByLabel('IP address', { exact: true }).fill('203.0.113.7');
    await ips.getByRole('button', { name: 'Block', exact: true }).click();
    await failed('The IP address couldn’t be blocked.');
    const emails = page.getByRole('region', { name: 'Emails' });
    await emails.getByLabel('Email', { exact: true }).fill('ann@example.com');
    await emails.getByRole('button', { name: 'Block', exact: true }).click();
    await failed('The email couldn’t be blocked.');
    const spammer = entry(page, 'spammer@example.com');
    await spammer.getByRole('button', { name: 'Edit note' }).click();
    await spammer.getByRole('button', { name: 'Save' }).click();
    await failed('The note couldn’t be saved.');
    await spammer.getByRole('button', { name: 'Cancel' }).click();

    // The list is read again after a change; when that fails too, the change's error stays.
    const request = page.waitForRequest(
      (r) =>
        r.url().includes('/v1/admin/block-list/') && r.method() === 'DELETE',
    );
    await failWith(page, list, broken, 'GET');
    await spammer.getByRole('button', { name: 'Unblock' }).click();
    const sent = sentReference(await request);
    await expect(
      page.getByRole('main').getByText('The block list couldn’t be loaded.'),
    ).toBeVisible();
    await expect(status(page, 'error')).toHaveText(
      withReference(`The email couldn’t be unblocked. ${why}`),
    );
    expect(await shownReference(status(page, 'error'))).toBe(sent);
  });

  test('is for admins only: a moderator is refused and has no link to it (REQ-ERR-018, REQ-ACC-030)', async ({
    page,
  }) => {
    await useSession(page, `moderator-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/block-list`);
    await expect(page.locator('[data-admin-refused]')).toHaveText(
      'This page is for admins.',
    );
    await expect(entry(page, 'spammer@example.com')).toHaveCount(0);
    const nav = page.getByRole('navigation', { name: 'Admin pages' });
    await expect(nav.getByRole('link')).toHaveText(['Moderation']);
  });
});
