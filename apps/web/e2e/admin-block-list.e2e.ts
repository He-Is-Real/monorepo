import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  accountButton,
  enlargeText,
  expectAllTargets,
  expectNoHorizontalOverflow,
  failWith,
  withReference,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// /admin/block-list (Joel 2026-11-11): an Admin sees the blocked emails and IP
// addresses, blocks an email and an address (with or without a note, Joel
// 2026-11-22), scrolls and searches each list, is told when one was already blocked, changes a note and unblocks them; Moderators are refused. The page
// fits every device; the behaviour runs on one phone and one desktop. The stub api-admin
// (stub-api-user.mjs) keeps each test's list apart by its session.

const BLOCK_LIST = `${WEB_SIGNED_IN_URL}/admin/block-list`;

async function useSession(page: Page, session: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}
const admin = () => `admin-${randomUUID().slice(0, 8)}`;
const entry = (page: Page, value: string) =>
  page.locator(`[data-blocked="${value}"]`);
/** An Admin whose lists have `n` more made-up entries each: sender-<n>@example.com is the newest. */
const adminWith = (n: number) =>
  `admin-${n}-blocks-${randomUUID().slice(0, 8)}`;
const part = (page: Page, name: 'Emails' | 'IP addresses') =>
  page.getByRole('region', { name, exact: true });
/** The entries on show in a part, top to bottom. */
const shown = (list: Locator) =>
  list
    .locator('[data-blocked]:visible')
    .evaluateAll((all) => all.map((e) => e.getAttribute('data-blocked')));
/**
 * End, pressed until the list's last entry is in view: each press draws more entries, until none
 * are left to draw.
 */
async function endOfList(page: Page, area: Locator, last: Locator) {
  await area.focus();
  const more = area.getByRole('button', { name: /^Show more/ });
  const rows = area.locator('[data-blocked]');
  while (await more.isVisible()) {
    const before = await rows.count();
    await page.keyboard.press('End');
    await expect.poll(() => rows.count()).toBeGreaterThan(before);
  }
  await page.keyboard.press('End');
  await expect(last).toBeInViewport();
}
const status = (page: Page, kind: 'done' | 'error') =>
  page.locator(`[data-block-status="${kind}"]`);

test('/admin/block-list fits with 44 px targets', async ({ page }) => {
  await useSession(page, admin());
  await page.goto(BLOCK_LIST);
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
    await page.goto(BLOCK_LIST);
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

    const emails = page.getByRole('region', { name: 'Emails', exact: true });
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
    const ips = page.getByRole('region', {
      name: 'IP addresses',
      exact: true,
    });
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

  for (const text of ['100%', '200%'] as const)
    test(`long lists keep to a limited height and scroll by keyboard, with text at ${text} (REQ-ACC-037, REQ-ACC-068, REQ-LOOK-036)`, async ({
      page,
    }) => {
      if (text === '200%') await enlargeText(page);
      await useSession(page, adminWith(120));
      await page.goto(BLOCK_LIST);
      for (const [name, box, last] of [
        ['Emails', 'Blocked emails', 'spammer@example.com'],
        ['IP addresses', 'Blocked IP addresses', '2001:db8::1'],
      ] as const) {
        const list = part(page, name);
        const area = list.getByRole('region', { name: box });
        await expect(area).toBeVisible();
        const half = (page.viewportSize()?.height ?? 0) / 2;
        expect((await area.boundingBox())?.height).toBeLessThanOrEqual(
          half + 1,
        );

        // Tab goes from the search to the area, then to its buttons, each with its whole outline
        // (2 px, 2 px away) inside the area.
        await list.getByRole('button', { name: 'Search' }).focus();
        await page.keyboard.press('Tab');
        await expect(area).toBeFocused();
        for (let i = 0; i < 8; i++) {
          await page.keyboard.press('Tab');
          await expect
            .poll(() =>
              area.evaluate((el) => {
                const on = document.activeElement;
                if (!on || on === el || !el.contains(on)) return 'not inside';
                const a = el.getBoundingClientRect();
                const b = on.getBoundingClientRect();
                return b.top - 4 >= a.top &&
                  b.bottom + 4 <= a.bottom &&
                  b.left - 4 >= a.left &&
                  b.right + 4 <= a.right
                  ? 'whole'
                  : `cut off: ${b.top - a.top}, ${a.bottom - b.bottom}`;
              }),
            )
            .toBe('whole');
        }

        // End reaches the oldest entry.
        await endOfList(page, area, entry(page, last));
      }
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);

      // A note is edited inside the area; Cancel goes back to its Edit note button.
      const oldest = entry(page, '2001:db8::1');
      const edit = oldest.getByRole('button', { name: 'Edit note' });
      await edit.click();
      const box = oldest.getByLabel('Why is it blocked?');
      await expect(box).toBeFocused();
      await oldest.getByRole('button', { name: 'Cancel' }).click();
      await expect(edit).toBeFocused();
      await edit.click();
      await box.fill('Same sender again.');
      await expectNoHorizontalOverflow(page);
      await oldest.getByRole('button', { name: 'Save' }).click();
      await expect(oldest.locator('[data-block-note]')).toHaveText(
        'Same sender again.',
      );
    });

  test('Tab skips no entry where the next ones are not drawn yet, with text at 200% (REQ-ACC-068, REQ-LOOK-036)', async ({
    page,
  }) => {
    await enlargeText(page);
    // The page never hears of a scroll: the slowest a busy phone can be to draw more by itself.
    await page.addInitScript(() =>
      window.addEventListener('scroll', (e) => e.stopImmediatePropagation(), {
        capture: true,
      }),
    );
    await useSession(page, adminWith(120));
    await page.goto(BLOCK_LIST);
    const ips = part(page, 'IP addresses');
    const button = (action: string, n: number) =>
      ips.getByRole('button', {
        name: `${action} 2001:db8::${n.toString(16)}`,
        exact: true,
      });
    // The newest is 120, so the 50th is 71 and the 100th is 21.
    for (const last of [71, 21]) {
      await button('Unblock', last).focus();
      await page.keyboard.press('Tab');
      const more = ips.getByRole('button', { name: 'Show more IP addresses' });
      await expect(more).toBeFocused();
      await expect(more).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Enter');
      await expect(button('Edit note on', last - 1)).toBeFocused();
      await expect(button('Edit note on', last - 1)).toBeInViewport({
        ratio: 1,
      });
      await page.keyboard.press('Tab');
      await expect(button('Unblock', last - 1)).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(button('Edit note on', last - 2)).toBeFocused();
    }
  });

  test('“Show more” draws the next entries and moves to the first of them (REQ-ACC-068, REQ-LOOK-036)', async ({
    page,
  }) => {
    await useSession(page, adminWith(120));
    await page.goto(BLOCK_LIST);
    const emails = part(page, 'Emails');
    const area = emails.getByRole('region', { name: 'Blocked emails' });
    const more = emails.getByRole('button', { name: 'Show more emails' });
    for (const [drawn, next] of [
      [50, 70],
      [100, 20],
    ] as const) {
      // Reaching the button draws nothing by itself, which would leave the new entries behind it.
      // The page draws more on the box's own scroll event, so the count is right only after it.
      await area.evaluate(
        (box, button) =>
          new Promise<void>((done) => {
            box.addEventListener('scroll', () => setTimeout(done), {
              once: true,
            });
            (button as HTMLElement).focus();
          }),
        await more.elementHandle(),
      );
      await expect(more).toBeInViewport();
      expect(await shown(emails)).toHaveLength(drawn);
      await page.keyboard.press('Enter');
      const first = entry(page, `sender-${next}@example.com`);
      await expect(
        first.getByRole('button', { name: 'Edit note' }),
      ).toBeFocused();
      await expect(first).toBeInViewport();
    }
    await expect(more).toHaveCount(0);
    expect(await shown(emails)).toHaveLength(121);
  });

  test('an admin searches each list by address, note and who blocked it (REQ-ACC-069, REQ-LOOK-003)', async ({
    page,
  }) => {
    await useSession(page, adminWith(60));
    await page.goto(BLOCK_LIST);
    const emails = part(page, 'Emails');
    const ips = part(page, 'IP addresses');
    const search = emails.getByRole('searchbox', { name: 'Search emails' });
    const line = emails.getByRole('status');

    // Capitals and spaces at the ends don't count, and Enter searches; newest first.
    await search.fill('  SENDER-5@Example.com ');
    await search.press('Enter');
    await expect(line).toHaveText(
      'Showing 1 of 61 emails for “SENDER-5@Example.com”.',
    );
    expect(await shown(emails)).toEqual(['sender-5@example.com']);
    // Each list has its own search. The box keeps the focus.
    await expect(entry(page, '2001:db8::3c')).toBeVisible();
    await expect(search).toBeFocused();

    // By note, with the magnifier, over every entry.
    await search.fill('batch 1');
    await emails.getByRole('button', { name: 'Search' }).click();
    await expect(line).toContainText('for “batch 1”.');
    expect(await shown(emails)).toEqual(
      [18, 17, 15, 14, 12].map((n) => `sender-${n}@example.com`),
    );

    // By who blocked it.
    await search.fill('joel@');
    await search.press('Enter');
    await expect(line).toHaveText('Showing 1 of 61 emails for “joel@”.');
    expect(await shown(emails)).toEqual(['spammer@example.com']);

    // A note being edited is kept while a search hides its entry.
    const spammer = entry(page, 'spammer@example.com');
    await spammer.getByRole('button', { name: 'Edit note' }).click();
    await spammer.getByLabel('Why is it blocked?').fill('Half a note');
    await search.fill('nobody-like-this');
    await search.press('Enter');
    await expect(line).toHaveText('No emails match “nobody-like-this”.');
    expect(await shown(emails)).toEqual([]);
    await search.fill('joel@');
    await search.press('Enter');
    await expect(spammer.getByLabel('Why is it blocked?')).toHaveValue(
      'Half a note',
    );

    // An empty search shows everything again.
    await search.fill('');
    await search.press('Enter');
    await expect(line).toBeEmpty();
    await expect(entry(page, 'sender-60@example.com')).toBeVisible();

    await ips
      .getByRole('searchbox', { name: 'Search IP addresses' })
      .fill('::3C');
    await ips.getByRole('button', { name: 'Search' }).click();
    await expect(ips.getByRole('status')).toHaveText(
      'Showing 1 of 60 IP addresses for “::3C”.',
    );
    expect(await shown(ips)).toEqual(['2001:db8::3c']);
  });

  test('blocking during a search shows the new entry (REQ-ACC-030, REQ-ACC-069)', async ({
    page,
  }) => {
    // No gliding (the site scrolls smoothly): the page would still be on its way to the IP search
    // when the Emails list gets the focus, and end with that list off the screen.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useSession(page, adminWith(120));
    await page.goto(BLOCK_LIST);
    const emails = part(page, 'Emails');
    const ips = part(page, 'IP addresses');
    const area = emails.getByRole('region', { name: 'Blocked emails' });
    const ipSearch = ips.getByRole('searchbox', {
      name: 'Search IP addresses',
    });
    await ipSearch.fill('::3C');
    await ipSearch.press('Enter');
    await expect(ips.getByRole('status')).toContainText('Showing 1 of 120');

    // A long list of matches, scrolled to its end.
    const search = emails.getByRole('searchbox', { name: 'Search emails' });
    await search.fill('sender-');
    await search.press('Enter');
    await expect(emails.getByRole('status')).toContainText('Showing 120 of');
    await endOfList(page, area, entry(page, 'sender-1@example.com'));

    await emails.getByLabel('Email', { exact: true }).fill('new@example.com');
    await emails.getByRole('button', { name: 'Block', exact: true }).click();
    await expect(status(page, 'done')).toHaveText(
      'new@example.com is blocked.',
    );
    await expect(search).toHaveValue('');
    await expect(emails.getByRole('status')).toBeEmpty();
    // The area is back at its top, where the new entry is.
    const added = entry(page, 'new@example.com');
    await expect(added).toBeVisible();
    expect((await shown(emails))[0]).toBe('new@example.com');
    // Brings the area onto the screen; the entry shows only if the area itself is at its top.
    await area.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(added.getByText('new@example.com')).toBeInViewport({
      ratio: 1,
    });

    // The other list's search stays, in the address too.
    await expect(ipSearch).toHaveValue('::3C');
    expect(await shown(ips)).toEqual(['2001:db8::3c']);
    await expect(page).toHaveURL(`${BLOCK_LIST}?q-ips=%3A%3A3C`);
  });

  test('both searches are in the address: a link, a reload and Back show them (REQ-LOOK-048, REQ-ACC-069)', async ({
    page,
  }) => {
    await useSession(page, adminWith(60));
    const emails = part(page, 'Emails');
    const ips = part(page, 'IP addresses');
    const emailSearch = emails.getByRole('searchbox', {
      name: 'Search emails',
    });
    const ipSearch = ips.getByRole('searchbox', {
      name: 'Search IP addresses',
    });
    const expectBoth = async () => {
      await expect(emailSearch).toHaveValue('sender-5@example.com');
      await expect(ipSearch).toHaveValue('::3c');
      await expect(emails.getByRole('status')).toContainText('Showing 1 of 61');
      expect(await shown(emails)).toEqual(['sender-5@example.com']);
      expect(await shown(ips)).toEqual(['2001:db8::3c']);
      // `ip` is another thing: the address to block, from a story's moderation view.
      await expect(ips.getByLabel('IP address', { exact: true })).toHaveValue(
        '203.0.113.7',
      );
    };

    // Each search joins the address beside what is there.
    await page.goto(`${BLOCK_LIST}?ip=203.0.113.7`);
    await emailSearch.fill('sender-5@example.com');
    await emailSearch.press('Enter');
    await expect(page).toHaveURL(
      `${BLOCK_LIST}?ip=203.0.113.7&q-emails=sender-5%40example.com`,
    );
    await ipSearch.fill('::3c');
    await ipSearch.press('Enter');
    const link = `${BLOCK_LIST}?ip=203.0.113.7&q-emails=sender-5%40example.com&q-ips=%3A%3A3c`;
    await expect(page).toHaveURL(link);
    await expectBoth();
    await page.reload();
    await expectBoth();

    // An empty search leaves nothing in the address; Back brings the search back, then takes
    // the last one away.
    await emailSearch.fill('');
    await emailSearch.press('Enter');
    await expect(page).toHaveURL(`${BLOCK_LIST}?ip=203.0.113.7&q-ips=%3A%3A3c`);
    await expect(entry(page, 'sender-60@example.com')).toBeVisible();
    await page.goBack();
    await expectBoth();
    await page.goBack();
    await expect(ipSearch).toHaveValue('');
    await expect(entry(page, '2001:db8::3b')).toBeVisible();

    // Opened as a link, with nothing searched before.
    await page.goto('about:blank');
    await page.goto(link);
    await expectBoth();
  });

  // Signing out in the header stays on the page, as a sign-out in another tab does.
  async function signOut(page: Page) {
    await accountButton(page).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('[data-admin-refused]')).toHaveText(
      'Sign in with an admin account to use this page.',
    );
  }
  const signIn = (page: Page) =>
    page.getByRole('link', { name: 'Sign in' }).click();
  /** On the sign-in page: what Clerk is given holds the page only. Goes back as Clerk does. */
  async function returnFromSignIn(page: Page) {
    await expect(page).toHaveURL(
      `${WEB_SIGNED_IN_URL}/sign-in?redirect_url=%2Fadmin%2Fblock-list`,
    );
    const clerk = page.locator('[data-sign-in-fixture]');
    await expect(clerk).toHaveAttribute('data-return-to', '/admin/block-list');
    await expect(clerk).toHaveAttribute(
      'data-sign-up-return-to',
      '/consent/terms?redirect_url=%2Fadmin%2Fblock-list',
    );
    await page.goto(BLOCK_LIST);
  }

  for (const [what, emails, count] of [
    ['an email', 'sender-5@example.com', 'Showing 1 of 61'],
    ['200 emoji', '🙂'.repeat(200), 'No emails match'],
  ] as const)
    test(`a link with searches still shows them after signing in, and the sign-in address never holds them: ${what} (REQ-LOOK-048)`, async ({
      page,
    }) => {
      const query = new URLSearchParams({
        ip: '203.0.113.7',
        'q-emails': emails,
        'q-ips': '::3c',
      });
      const addresses: string[] = [];
      page.on('request', (req) => addresses.push(req.url()));
      await useSession(page, adminWith(60));
      await page.goto(`${BLOCK_LIST}?${query}`);
      await signOut(page);
      addresses.length = 0;
      await signIn(page);
      await returnFromSignIn(page);
      const emailPart = part(page, 'Emails');
      const ips = part(page, 'IP addresses');
      await expect(emailPart.getByRole('status')).toContainText(count);
      await expect(emailPart.getByRole('searchbox')).toHaveValue(emails);
      expect(await shown(ips)).toEqual(['2001:db8::3c']);
      await expect(ips.getByLabel('IP address', { exact: true })).toHaveValue(
        '203.0.113.7',
      );
      await expect(page).toHaveURL(`${BLOCK_LIST}?${query}`);
      expect(
        addresses.filter((url) =>
          [...query.values()].some((value) =>
            // Decoded once for each address inside another.
            decodeURIComponent(decodeURIComponent(url)).includes(value),
          ),
        ),
      ).toEqual([]);

      // Used once: the page opened afresh starts with no search.
      await page.goto(BLOCK_LIST);
      await expect(entry(page, 'sender-60@example.com')).toBeVisible();
      await expect(page).toHaveURL(BLOCK_LIST);
    });

  test('searches wait through signing in and the terms step, and that address never holds them (REQ-LOOK-048)', async ({
    page,
    request,
  }) => {
    const session = adminWith(60);
    await request.post(`${STUB_USER_URL}/__e2e/sessions/${session}`, {
      data: { terms: 0 },
    });
    await useSession(page, session);
    await page.goto(
      `${BLOCK_LIST}?q-emails=sender-5%40example.com&q-ips=%3A%3A3c`,
    );
    const terms = `${WEB_SIGNED_IN_URL}/consent/terms?redirect_url=%2Fadmin%2Fblock-list`;
    await expect(page).toHaveURL(terms);
    // Signed out on the step, and in again: back at the page, which asks for the terms again.
    await accountButton(page).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('link', { name: 'Sign in to continue' }).click();
    await expect(page.locator('[data-sign-in-fixture]')).toHaveAttribute(
      'data-return-to',
      '/consent/terms?redirect_url=%2Fadmin%2Fblock-list',
    );
    await page.goto(BLOCK_LIST);
    await expect(page).toHaveURL(terms);
    await page
      .locator('label')
      .filter({ hasText: 'I agree to version 2 of the terms of use.' })
      .click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(
      `${BLOCK_LIST}?q-emails=sender-5%40example.com&q-ips=%3A%3A3c`,
    );
    await expect(entry(page, 'sender-5@example.com')).toBeVisible();
    expect(await shown(part(page, 'Emails'))).toEqual(['sender-5@example.com']);
    expect(await shown(part(page, 'IP addresses'))).toEqual(['2001:db8::3c']);
  });

  test('searches wait through the testimony consent step, and that address never holds them (REQ-LOOK-048)', async ({
    page,
    request,
  }) => {
    const session = adminWith(60);
    await request.post(`${STUB_USER_URL}/__e2e/sessions/${session}`, {
      data: { testimony: 1 },
    });
    await useSession(page, session);
    await page.goto(`${BLOCK_LIST}?q-emails=sender-5%40example.com`);
    await page.getByRole('link', { name: 'Read what’s changed' }).click();
    await expect(page).toHaveURL(
      `${WEB_SIGNED_IN_URL}/consent/testimony?redirect_url=%2Fadmin%2Fblock-list`,
    );
    await page
      .getByRole('region', { name: 'Not now' })
      .getByRole('link', { name: 'Not now' })
      .click();
    await expect(page).toHaveURL(
      `${BLOCK_LIST}?q-emails=sender-5%40example.com`,
    );
    await expect(part(page, 'Emails').getByRole('status')).toContainText(
      'Showing 1 of 61',
    );
  });

  test('searches left behind on the way to sign in are forgotten on another page (REQ-LOOK-048)', async ({
    page,
  }) => {
    await useSession(page, adminWith(60));
    await page.goto(`${BLOCK_LIST}?q-emails=sender-5%40example.com`);
    await signOut(page);
    await signIn(page);
    await expect(page.locator('[data-sign-in-fixture]')).toBeVisible();
    const kept = () => page.evaluate(() => window.sessionStorage.length);
    expect(await kept()).toBe(1);
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    await expect.poll(kept).toBe(0);
  });

  for (const [what, minutes, person, back] of [
    ['14 minutes later are back', 14, null, true],
    ['16 minutes later are gone', 16, null, false],
    ['by another Admin are gone', 0, 'user_e2eother', false],
  ] as const)
    test(`searches kept while signing in, returned to ${what} (REQ-LOOK-048)`, async ({
      page,
    }) => {
      const query = '?q-emails=sender-5%40example.com';
      await useSession(page, adminWith(60));
      await page.goto(`${BLOCK_LIST}${query}`);
      await signOut(page);
      await signIn(page);
      await expect(page.locator('[data-sign-in-fixture]')).toBeVisible();
      await page.clock.setFixedTime(Date.now() + minutes * 60_000);
      if (person)
        await page.evaluate(
          (p) => window.localStorage.setItem('e2e-person', p),
          person,
        );
      await returnFromSignIn(page);
      await expect(
        entry(page, back ? 'sender-5@example.com' : 'sender-60@example.com'),
      ).toBeVisible();
      await expect(page).toHaveURL(`${BLOCK_LIST}${back ? query : ''}`);
      expect(await page.evaluate(() => window.sessionStorage.length)).toBe(0);
    });

  test('an old sign-in link that holds an address to block gives Clerk the page only, and its own address is cleaned (REQ-LOOK-048)', async ({
    page,
  }) => {
    const old = encodeURIComponent('/admin/block-list?ip=203.0.113.7');
    for (const [link, back] of [
      [old, '/admin/block-list'],
      [
        encodeURIComponent(`/consent/terms?redirect_url=${old}`),
        '/consent/terms?redirect_url=%2Fadmin%2Fblock-list',
      ],
    ]) {
      await page.goto(`${WEB_SIGNED_IN_URL}/sign-in?redirect_url=${link}`);
      const clerk = page.locator('[data-sign-in-fixture]');
      await expect(clerk).toHaveAttribute('data-return-to', back);
      await expect(clerk).toHaveAttribute(
        'data-sign-up-return-to',
        '/consent/terms?redirect_url=%2Fadmin%2Fblock-list',
      );
      // Clerk sends this page's own address when Google is pressed.
      await expect(page).toHaveURL(
        `${WEB_SIGNED_IN_URL}/sign-in?redirect_url=${encodeURIComponent(back)}`,
      );
    }
  });

  test('without the browser’s storage, signing in still returns to the page, with no search (REQ-LOOK-048)', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'sessionStorage', {
        get() {
          throw new DOMException('blocked', 'SecurityError');
        },
      }),
    );
    await useSession(page, adminWith(60));
    await page.goto(`${BLOCK_LIST}?q-emails=sender-5%40example.com`);
    await signOut(page);
    await signIn(page);
    await returnFromSignIn(page);
    await expect(entry(page, 'sender-60@example.com')).toBeVisible();
    await expect(page).toHaveURL(BLOCK_LIST);
  });

  test('while a change is saved, a status says so and holds the focus, then its result does (REQ-ACC-030, REQ-ACC-033)', async ({
    page,
  }) => {
    await useSession(page, admin());
    // Each change waits here until the test answers it.
    const held: ((answer: 'send' | 'fail') => Promise<void>)[] = [];
    await page.route('**/v1/admin/block-list/**', (route) => {
      held.push((answer) =>
        answer === 'send' ? route.continue() : route.abort(),
      );
    });
    const answer = async (how: 'send' | 'fail') => {
      await expect.poll(() => held.length).toBe(1);
      await held.pop()?.(how);
    };
    const busy = page.locator('[data-block-status="busy"]');
    const spammer = entry(page, 'spammer@example.com');
    const expectSaving = async (words: string) => {
      await expect(busy).toHaveText(words);
      await expect(busy).toBeFocused();
      await expect(page.getByRole('status').getByText(words)).toBeVisible();
      // The lists are locked, and the status is outside them.
      const locked = page.locator('[inert]');
      await expect(locked.filter({ has: spammer })).toHaveCount(1);
      await expect(locked.filter({ has: busy })).toHaveCount(0);
    };
    await page.goto(BLOCK_LIST);

    // A note that isn't saved: what was typed stays, and the alert has the focus.
    await spammer.getByRole('button', { name: 'Edit note' }).click();
    const box = spammer.locator('textarea');
    await box.fill('Half a note');
    await spammer.getByRole('button', { name: 'Save' }).click();
    await expectSaving('Saving the note on spammer@example.com…');
    await answer('fail');
    await expect(
      page.getByRole('alert').and(status(page, 'error')),
    ).toBeFocused();
    await expect(busy).toHaveCount(0);
    await expect(box).toHaveValue('Half a note');

    await spammer.getByRole('button', { name: 'Save' }).click();
    await expectSaving('Saving the note on spammer@example.com…');
    await answer('send');
    await expect(status(page, 'done')).toHaveText(
      'The note on spammer@example.com is saved.',
    );
    await expect(status(page, 'done')).toBeFocused();

    const emails = part(page, 'Emails');
    await emails.getByLabel('Email', { exact: true }).fill('new@example.com');
    await emails.getByRole('button', { name: 'Block', exact: true }).click();
    await expectSaving('Blocking new@example.com…');
    await answer('send');
    await expect(status(page, 'done')).toBeFocused();

    await page
      .getByRole('button', { name: 'Unblock spammer@example.com' })
      .click();
    await expectSaving('Unblocking spammer@example.com…');
    await answer('send');
    await expect(status(page, 'done')).toHaveText(
      'spammer@example.com is no longer blocked.',
    );
    await expect(status(page, 'done')).toBeFocused();
  });

  test('when the lists can’t be read again after a change, they stay, and so does a note being typed (REQ-ACC-030, REQ-ADM-031)', async ({
    page,
  }) => {
    await useSession(page, admin());
    await page.goto(BLOCK_LIST);
    const spammer = entry(page, 'spammer@example.com');
    const box = spammer.locator('textarea');
    const outdated = page.locator('[data-block-list-outdated]');
    await spammer.getByRole('button', { name: 'Edit note' }).click();
    await box.fill('Half a note');
    await page.route('**/v1/admin/block-list', (route) => route.abort());
    await page.route('**/v1/admin/block-list/**', (route) => route.abort());
    const readAgain = () =>
      page.waitForEvent('requestfailed', (req) =>
        req.url().endsWith('/v1/admin/block-list'),
      );

    // Neither the save nor the read works: both are said, and the save's keeps the focus.
    let read = readAgain();
    await spammer.getByRole('button', { name: 'Save' }).click();
    await read;
    await expect(status(page, 'error')).toBeFocused();
    await expect(outdated).toBeVisible();
    await expect(box).toHaveValue('Half a note');

    // The change works, the read doesn't: both are said.
    await page.unroute('**/v1/admin/block-list/**');
    const emails = part(page, 'Emails');
    await emails.getByLabel('Email', { exact: true }).fill('new@example.com');
    read = readAgain();
    await emails.getByRole('button', { name: 'Block', exact: true }).click();
    await read;
    await expect(status(page, 'done')).toBeFocused();
    await expect(page.getByRole('alert').and(outdated)).toContainText(
      'The lists below may be out of date.',
    );
    await expect(box).toHaveValue('Half a note');

    // The next read that works brings the lists up to date.
    await page.unroute('**/v1/admin/block-list');
    await spammer.getByRole('button', { name: 'Save' }).click();
    await expect(spammer.locator('[data-block-note]')).toHaveText(
      'Half a note',
    );
    await expect(entry(page, 'new@example.com')).toBeVisible();
    await expect(outdated).toHaveCount(0);

    // Nothing read yet: the page has only the message.
    await page.route('**/v1/admin/block-list', (route) => route.abort());
    await page.reload();
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
    await expect(emails).toHaveCount(0);
  });

  test('when the person is no longer an Admin, the lists leave the page (REQ-ACC-030)', async ({
    page,
  }) => {
    await useSession(page, admin());
    await page.goto(BLOCK_LIST);
    const spammer = entry(page, 'spammer@example.com');
    await expect(spammer).toBeVisible();
    // The change works; reading the lists after it is refused.
    await failWith(
      page,
      '**/v1/admin/block-list',
      { title: 'Forbidden', status: 403, code: 'role_required' },
      'GET',
    );
    await page
      .getByRole('button', { name: 'Unblock spammer@example.com' })
      .click();
    await expect(
      page.getByRole('main').getByText('The block list couldn’t be loaded.'),
    ).toBeVisible();
    await expect(part(page, 'Emails')).toHaveCount(0);
    await expect(part(page, 'IP addresses')).toHaveCount(0);
    await expect(status(page, 'done')).toBeFocused();
  });

  test('requests the page makes carry no search in their referrer (REQ-LOOK-048)', async ({
    page,
  }) => {
    const referrers: string[] = [];
    page.on('request', (req) => {
      const referrer = req.headers()['referer'];
      if (referrer) referrers.push(referrer);
    });
    await useSession(page, adminWith(1));
    await page.goto(`${BLOCK_LIST}?q-emails=sender-1%40example.com`);
    await expect(entry(page, 'sender-1@example.com')).toBeVisible();
    await page.getByRole('link', { name: 'Staff', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/staff$/);
    expect(new Set(referrers)).toEqual(new Set([`${WEB_SIGNED_IN_URL}/`]));
  });

  test('is for admins only: a moderator is refused and has no link to it (REQ-ERR-018, REQ-ACC-030)', async ({
    page,
  }) => {
    await useSession(page, `moderator-${randomUUID().slice(0, 8)}`);
    await page.goto(BLOCK_LIST);
    await expect(page.locator('[data-admin-refused]')).toHaveText(
      'This page is for admins.',
    );
    await expect(entry(page, 'spammer@example.com')).toHaveCount(0);
    const nav = page.getByRole('navigation', { name: 'Admin pages' });
    await expect(nav.getByRole('link')).toHaveText([
      'Moderation',
      'AI check',
      'AI Test Dataset',
      'Staff',
    ]);
  });
});

test('a random session name that starts with digits adds no made-up entries to the stub’s block list', async ({
  request,
}, info) => {
  test.skip(info.project.name !== 'desktop-1280', 'one device');
  const session = 'admin-blocks-00001234-dc51-451a-8fff-cd8d28b45ac0';
  const res = await request.get(`${STUB_USER_URL}/v1/admin/block-list`, {
    headers: { authorization: `Bearer ${fixtureToken(session)}` },
  });
  const { emails, ips } = await res.json();
  expect([emails.length, ips.length]).toEqual([1, 0]);
});
