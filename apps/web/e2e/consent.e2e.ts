import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectNotFoundPage,
  failWith,
  watchStoriesOpening,
  withReference,
} from './helpers';
import {
  sentReference as referenceSent,
  shownReference as referenceShown,
} from './no-answer';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';
import { NO_ANSWER, TRY_AGAIN_LATER } from '../src/lib/try-again-later';

// Plan 4e, SP1: agreeing to the terms of use, the testimony consent and the sharing principles, and
// the admins' page that saves new versions of the four legal texts, the sharing principles and the
// Get ready texts, on the signed-in server against the stub api-user (stub-api-user.mjs, checked
// against the contracts in contract.e2e.ts). The texts and their versions are legal-fixtures.mjs:
// terms of use 0–2, testimony consent 0–3, social media sharing 0–1, privacy notice 0–1, sharing
// principles 0–1, guidelines 0, questions 0–1. What the database records and refuses is api-user's
// integration tests.

/** A new person for this test: their session in the stub, and in the page's storage. */
async function person(
  page: Page,
  request: APIRequestContext,
  seed: Record<string, unknown>,
  prefix = '',
) {
  const id = `${prefix}${randomUUID().replace(/-/g, '')}`;
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: seed,
  });
  expect(res.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  return {
    id,
    /** The agreements the page sent, oldest first. */
    agreed: async () =>
      (
        await (
          await request.get(`${STUB_USER_URL}/__e2e/sessions/${id}/agreed`)
        ).json()
      ).requests as { document: string; version: number }[],
  };
}

const tick = (page: Page, label: string | RegExp) =>
  page.locator('label').filter({ hasText: label }).click();
const CONTINUE = { name: 'Continue', exact: true } as const;

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('sign-up: one box for the terms, their text folded until opened, with the privacy notice, and nothing saved until it’s ticked (REQ-CON-011, REQ-CON-015, REQ-CON-016, REQ-CON-052)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { terms: null }, 'unaccepted');
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    // A new account goes to the terms first, and comes back after.
    await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=%2Fabout$/);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Welcome to He Is Real Today',
      }),
    ).toBeVisible();
    const form = page.locator('[data-agreement="terms-of-use"]');
    await expect(form).toHaveAttribute('data-agreement-version', '2');
    await expect(form.getByRole('checkbox')).toHaveCount(1);
    await expect(form.getByRole('checkbox')).not.toBeChecked();
    // The terms start folded; opened, the whole latest text, with nothing to switch.
    const text = form.locator('[data-legal-document="terms-of-use"]');
    await expect(text).toBeHidden();
    await form.getByText('Read the terms of use (version 2)').click();
    await expect(text).toBeVisible();
    await expect(text).toContainText('in your own words');
    await expect(form.getByRole('switch')).toHaveCount(0);
    await expect(form.getByRole('link', { name: /full terms/ })).toHaveCount(0);
    await expect(
      page.locator('[data-privacy-notice-link]').getByRole('link', {
        name: 'privacy notice',
      }),
    ).toHaveAttribute('href', '/privacy');
    await page.getByRole('button', CONTINUE).click();
    await expect(form).toContainText(
      'Tick the box to continue. Nothing is saved until you do.',
    );
    expect(await me.agreed()).toEqual([]);
    await tick(page, 'I am 18 or over and agree to the terms of use.');
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/about`);
    expect(await me.agreed()).toEqual([
      { document: 'terms-of-use', version: 2 },
    ]);
  });

  test('changed terms: folded, the full text when opened, what changed behind a switch that starts off, and agreeing again (REQ-CON-018, REQ-CON-023, REQ-CON-053)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { terms: 0 });
    await page.goto(`${WEB_SIGNED_IN_URL}/stories`);
    await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=%2Fstories$/);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Our terms of use have changed',
      }),
    ).toBeVisible();
    const form = page.locator('[data-agreement="terms-of-use"]');
    await expect(form).toContainText(
      'You agreed to version 0 on 26 Oct 2026. Please agree to version 2 to carry on.',
    );
    const text = form.locator('[data-legal-document="terms-of-use"]');
    const changes = form.getByRole('switch', {
      name: 'Show what changed since version 0',
    });
    await expect(text).toBeHidden();
    await expect(changes).toBeHidden();
    await form.getByText('Read the terms of use (version 2)').click();
    // Opened: the plain latest text, and the switch off.
    await expect(text).toContainText('in your own words');
    await expect(changes).toHaveAttribute('aria-checked', 'false');
    await expect(form.locator('[data-redline]')).toHaveCount(0);
    // On: both later versions' words, against version 0, marked for screen readers too.
    await changes.click();
    await expect(changes).toHaveAttribute('aria-checked', 'true');
    await expect(form.locator('[data-redline] ins')).toHaveText([
      /\[added: .*and tell us if someone else uses your account.*\]/,
      /\[added: .*and in your own words.*\]/,
    ]);
    await expect(text).toHaveCount(0);
    await expect(page.locator('[data-privacy-notice-link]')).toBeVisible();

    // Nothing about it is kept: a new visit starts folded, with the switch off.
    await page.reload();
    await expect(
      form.getByText('Read the terms of use (version 2)'),
    ).toBeVisible();
    await expect(text).toBeHidden();
    await form.getByText('Read the terms of use (version 2)').click();
    await expect(changes).toHaveAttribute('aria-checked', 'false');
    await expect(text).toBeVisible();

    await tick(page, 'I agree to version 2 of the terms of use.');
    const expectStoriesAtItsTop = await watchStoriesOpening(page);
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(/\/stories/);
    await expectStoriesAtItsTop(`${WEB_SIGNED_IN_URL}/stories`);
    expect(await me.agreed()).toEqual([
      { document: 'terms-of-use', version: 2 },
    ]);
  });

  test('an opened text, and what changed, stay in a box at most half the screen high that scrolls inside itself, with the switch above it (REQ-CON-055)', async ({
    page,
    request,
  }) => {
    await person(page, request, { terms: 0 });
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms`);
    const form = page.locator('[data-agreement="terms-of-use"]');
    await form.getByText('Read the terms of use (version 2)').click();
    const viewport = page.viewportSize()!;
    const changes = form.getByRole('switch', {
      name: 'Show what changed since version 0',
    });
    for (const [name, on] of [
      ['The terms of use, version 2', false],
      ['What changed in the terms of use since version 0', true],
    ] as const) {
      if (on) await changes.click();
      const box = form.getByRole('region', { name, exact: true });
      await expect(box).toBeVisible();
      // The switch is above the box, never scrolled away with it.
      await expect(box.getByRole('switch')).toHaveCount(0);
      const [boxAt, switchAt] = await Promise.all([
        box.boundingBox(),
        changes.boundingBox(),
      ]);
      expect(switchAt!.y + switchAt!.height).toBeLessThanOrEqual(boxAt!.y);
      expect(boxAt!.height).toBeLessThanOrEqual(viewport.height / 2 + 1);
    }
    // On a phone the whole text is taller than its box, and the keyboard scrolls it.
    await changes.click();
    const text = form.getByRole('region', {
      name: 'The terms of use, version 2',
    });
    if (viewport.width < 480) {
      const size = await text.evaluate((el) => ({
        scroll: el.scrollHeight,
        client: el.clientHeight,
      }));
      expect(size.scroll).toBeGreaterThan(size.client);
      await text.focus();
      await page.keyboard.press('PageDown');
      await expect
        .poll(() => text.evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0);
    }
  });

  test('a newer version saved while reading: nothing is agreed, the text folds with its switch off, and the box is unticked (REQ-CON-018, REQ-CON-054)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      terms: 0,
      staleOnce: ['terms-of-use'],
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/stories`);
    await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=%2Fstories$/);
    const form = page.locator('[data-agreement="terms-of-use"]');
    const summary = form.getByText('Read the terms of use (version 2)');
    const changes = form.getByRole('switch', {
      name: 'Show what changed since version 0',
    });
    await summary.click();
    await changes.click();
    await expect(form.locator('[data-redline]')).toBeVisible();
    await tick(page, 'I agree to version 2 of the terms of use.');
    await page.getByRole('button', CONTINUE).click();
    await expect(form.locator('[data-agreement-problem]')).toHaveText(
      'We updated the terms of use while you were reading. Tick the box again to agree to version 2.',
    );
    await expect(form.getByRole('checkbox')).not.toBeChecked();
    await expect(form.locator('[data-folded-text]')).not.toHaveAttribute(
      'open',
    );
    await expect(form.locator('[data-redline]')).toBeHidden();
    await summary.click();
    await expect(changes).toHaveAttribute('aria-checked', 'false');
    await expect(form.locator('[data-legal-document]')).toBeVisible();
    await tick(page, 'I agree to version 2 of the terms of use.');
    const expectStoriesAtItsTop = await watchStoriesOpening(page);
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(/\/stories/);
    await expectStoriesAtItsTop(`${WEB_SIGNED_IN_URL}/stories`);
    expect(await me.agreed()).toEqual([
      { document: 'terms-of-use', version: 2 },
      { document: 'terms-of-use', version: 2 },
    ]);
  });

  test('a newer version saved while reading the terms for the first time: nothing is agreed, and the step starts again with a pop-up saying so (REQ-CON-018, REQ-CON-056)', async ({
    page,
    request,
  }) => {
    const me = await person(
      page,
      request,
      { terms: null, staleOnce: ['terms-of-use'] },
      'unaccepted',
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms?redirect_url=%2Fabout`);
    const form = page.locator('[data-agreement="terms-of-use"]');
    const summary = form.getByText('Read the terms of use (version 2)');
    await summary.click();
    await tick(page, 'I am 18 or over and agree to the terms of use.');
    await page.getByRole('button', CONTINUE).click();
    const popUp = page.getByRole('dialog', {
      name: 'Our terms of use have changed',
    });
    await expect(popUp).toContainText(
      'We updated the terms of use while you were reading. Please read version 2, then tick the box to agree.',
    );
    await popUp.getByRole('button', { name: 'OK' }).click();
    await expect(popUp).toBeHidden();
    // As a fresh page: folded, unticked, no inline message, and nothing to switch.
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Welcome to He Is Real Today',
      }),
    ).toBeVisible();
    await expect(form.locator('[data-folded-text]')).not.toHaveAttribute(
      'open',
    );
    await expect(form.locator('[data-agreement-problem]')).toHaveCount(0);
    await expect(form.getByRole('checkbox')).not.toBeChecked();
    await summary.click();
    await expect(form.getByRole('switch')).toHaveCount(0);
    expect(await me.agreed()).toHaveLength(1);
    await tick(page, 'I am 18 or over and agree to the terms of use.');
    await page.getByRole('button', CONTINUE).click();
    // The same step and the same way back.
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/about`);
    expect(await me.agreed()).toEqual([
      { document: 'terms-of-use', version: 2 },
      { document: 'terms-of-use', version: 2 },
    ]);
  });

  test('a newer version saved while reading, then the texts fail to load: trying again still compares with the agreed version (REQ-CON-023, REQ-CON-054)', async ({
    page,
    request,
  }) => {
    await person(page, request, { terms: 0, staleOnce: ['terms-of-use'] });
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms`);
    const form = page.locator('[data-agreement="terms-of-use"]');
    await expect(form).toBeVisible();
    // The texts come from web's `GET /agreement-texts`: fail them until let through.
    let failing = true;
    await page.route('**/agreement-texts?*', (route) =>
      failing ? route.abort() : route.fallback(),
    );
    await tick(page, 'I agree to version 2 of the terms of use.');
    await page.getByRole('button', CONTINUE).click();
    const unavailable = page.locator('[data-agreement-unavailable]');
    await expect(unavailable).toBeVisible();
    failing = false;
    await unavailable.getByRole('button', { name: 'Try again' }).click();
    await expect(form).toContainText(
      'You agreed to version 0 on 26 Oct 2026. Please agree to version 2 to carry on.',
    );
    await form.getByText('Read the terms of use (version 2)').click();
    await expect(
      form.getByRole('switch', { name: 'Show what changed since version 0' }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  /** The texts come from web's `GET /agreement-texts`: `fail` answers the first call. */
  async function textsFailOnce(
    page: Page,
    fail: (route: import('@playwright/test').Route) => Promise<void> | void,
  ) {
    let failed = false;
    await page.route('**/agreement-texts?*', (route) => {
      if (failed) return route.fallback();
      failed = true;
      return fail(route);
    });
  }

  /** The reference a call to the texts sent as its `traceparent` (the trace id with dashes). */
  const sentReference = (traceparent: string | undefined): string => {
    const id = /^00-([0-9a-f]{32})-/.exec(traceparent ?? '')?.[1] ?? '';
    return id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  };

  /** The reference under the step's message. */
  async function shownReference(page: Page): Promise<string> {
    const value = page.locator(
      '[data-agreement-unavailable] [data-reference-value]',
    );
    await expect(value).toHaveText(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    return (await value.textContent()) ?? '';
  }

  test('the texts get no answer: it says so with Try again, and the reference is reported (REQ-ERR-005, REQ-ERR-006, REQ-ERR-010, REQ-ERR-013)', async ({
    page,
    request,
  }) => {
    await person(page, request, { terms: null });
    let sent: string | undefined;
    await textsFailOnce(page, (route) => {
      sent = route.request().headers()['traceparent'];
      return route.abort('internetdisconnected');
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms`);
    const unavailable = page.locator('[data-agreement-unavailable]');
    await expect(unavailable.getByRole('alert')).toContainText(NO_ANSWER);
    await expect(page.getByText(TRY_AGAIN_LATER)).toHaveCount(0);
    const reference = await shownReference(page);
    expect(reference).toBe(sentReference(sent));
    await unavailable.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('[data-agreement="terms-of-use"]')).toBeVisible();
    // The call that got through sends the waiting report, with the reference that was shown.
    await expect
      .poll(async () => {
        const res = await page.request.get(
          `${STUB_USER_URL}/__e2e/error-reports`,
        );
        const { reports } = (await res.json()) as {
          reports: { reference: string; route: string; kind: string }[];
        };
        return reports.find((r) => r.reference === reference);
      })
      .toEqual({ reference, route: '/consent/terms', kind: 'no_answer' });
  });

  test('the texts get no answer in time: Try again sends a new call that is answered, though the first never was (REQ-ERR-005, REQ-ERR-006)', async ({
    page,
    request,
  }) => {
    await person(page, request, { terms: null });
    // The page's clock, so the time allowed can pass at once.
    await page.clock.install();
    // The first call is held open and never answered; later ones go through.
    let calls = 0;
    await page.route('**/agreement-texts?*', (route) => {
      calls += 1;
      return calls === 1 ? undefined : route.fallback();
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms`);
    await expect.poll(() => calls).toBe(1);
    await page.clock.fastForward('00:31');
    const unavailable = page.locator('[data-agreement-unavailable]');
    await expect(unavailable.getByRole('alert')).toContainText(NO_ANSWER);
    await unavailable.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('[data-agreement="terms-of-use"]')).toBeVisible();
    expect(calls).toBe(2);
  });

  test('the texts fail on our side: only “something went wrong”, with that call’s reference and Try again (REQ-ERR-001, REQ-ERR-008, REQ-ERR-010)', async ({
    page,
    request,
  }) => {
    await person(page, request, { terms: null });
    // Web's server answers (its event for the call carries the traceparent's trace id as `ref`,
    // request-events.e2e.ts), but with an error.
    let sent: string | undefined;
    await textsFailOnce(page, async (route) => {
      sent = route.request().headers()['traceparent'];
      const response = await route.fetch();
      await route.fulfill({ response, status: 503, body: '' });
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/consent/terms`);
    const unavailable = page.locator('[data-agreement-unavailable]');
    await expect(unavailable.getByRole('alert')).toContainText(TRY_AGAIN_LATER);
    await expect(page.getByText(NO_ANSWER)).toHaveCount(0);
    // The reference shown is the failed call's own, the one web's server logged it under.
    expect(await shownReference(page)).toBe(sentReference(sent));
    await unavailable.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('[data-agreement="terms-of-use"]')).toBeVisible();
  });

  test('changed testimony consent: a banner, the redline, and stories stay up if not now (REQ-CON-023, REQ-CON-024)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { testimony: 1 });
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    const banner = page.locator('[data-consent-banner]');
    await expect(banner).toContainText('Our testimony consent has changed');
    // A region named by its heading, as before the notice look.
    await expect(
      page.getByRole('region', { name: 'Our testimony consent has changed' }),
    ).toBeVisible();
    // "Not now" hides it for now.
    await banner.getByRole('button', { name: 'Not now' }).click();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await banner.getByRole('link', { name: 'Read what’s changed' }).click();
    await expect(page).toHaveURL(
      /\/consent\/testimony\?redirect_url=%2Fabout$/,
    );
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Our testimony consent has changed',
      }),
    ).toBeVisible();
    const form = page.locator('[data-agreement="testimony-consent"]');
    await expect(form).toContainText('Please agree to version 3 to carry on.');
    await form.getByText('Read the testimony consent (version 3)').click();
    await form
      .getByRole('switch', { name: 'Show what changed since version 1' })
      .click();
    await expect(form.locator('[data-redline] ins')).toHaveCount(2);
    await expect(form.locator('[data-redline]')).toContainText(
      '[added: , from your profile]',
    );
    await expect(page.getByRole('region', { name: 'Not now' })).toContainText(
      'Your published stories stay up.',
    );
    await tick(page, 'I agree to version 3 of the testimony consent.');
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/about`);
    await expect(banner).toHaveCount(0);
    expect(await me.agreed()).toEqual([
      { document: 'testimony-consent', version: 3 },
    ]);
  });

  test('agreeing to the testimony consent with its text open returns to the top of Stories (REQ-CON-023)', async ({
    page,
    request,
  }) => {
    await person(page, request, { testimony: 1 });
    await page.goto(
      `${WEB_SIGNED_IN_URL}/consent/testimony?redirect_url=%2Fstories`,
    );
    const form = page.locator('[data-agreement="testimony-consent"]');
    await form.getByText('Read the testimony consent (version 3)').click();
    await form
      .getByRole('switch', { name: 'Show what changed since version 1' })
      .click();
    await tick(page, 'I agree to version 3 of the testimony consent.');
    const expectStoriesAtItsTop = await watchStoriesOpening(page);
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(/\/stories/);
    await expectStoriesAtItsTop(`${WEB_SIGNED_IN_URL}/stories`);
  });

  // SP1: the sharing principles are asked for like the testimony consent, beside it.
  test('changed sharing principles: a banner, the redline, and stories stay up if not now (REQ-CON-023, REQ-CON-024, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { testimony: 3, principles: 0 });
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    const banner = page.locator('[data-consent-banner]');
    await expect(banner).toContainText('Our sharing principles have changed');
    await banner.getByRole('link', { name: 'Read what’s changed' }).click();
    await expect(page).toHaveURL(
      /\/consent\/testimony\?redirect_url=%2Fabout$/,
    );
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Our sharing principles have changed',
      }),
    ).toBeVisible();
    // The testimony consent they are up to date with isn't asked for again.
    await expect(page.locator('[data-agreement]')).toHaveCount(1);
    const form = page.locator('[data-agreement="sharing-principles"]');
    await expect(form).toContainText(
      'You agreed to version 0 on 26 Oct 2026. Please agree to version 1 to carry on.',
    );
    await form.getByText('Read the sharing principles (version 1)').click();
    await form
      .getByRole('switch', { name: 'Show what changed since version 0' })
      .click();
    await expect(form.locator('[data-redline] ins')).toHaveText([
      '[added: in love,]',
    ]);
    await expect(page.getByRole('region', { name: 'Not now' })).toContainText(
      'Your published stories stay up.',
    );
    await tick(
      page,
      'I have read and will follow version 1 of the sharing principles.',
    );
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/about`);
    await expect(banner).toHaveCount(0);
    expect(await me.agreed()).toEqual([
      { document: 'sharing-principles', version: 1 },
    ]);
  });

  test('both story texts changed: one banner and one step, each with its own box and what changed (REQ-CON-024, REQ-CON-052, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { testimony: 1, principles: 0 });
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    const both = 'Our testimony consent and sharing principles have changed';
    const banner = page.locator('[data-consent-banner]');
    await expect(banner).toContainText(both);
    await banner.getByRole('link', { name: 'Read what’s changed' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: both }),
    ).toBeVisible();
    for (const [document, words] of [
      ['testimony-consent', 'version 1 of the testimony consent'],
      ['sharing-principles', 'version 0 of the sharing principles'],
    ]) {
      const text = page.locator(`[data-agreement="${document}"]`);
      await expect(text).toContainText(`You agreed to ${words} on`);
      await expect(text.getByRole('checkbox')).toHaveCount(1);
      await expect(text.getByRole('checkbox')).not.toBeChecked();
    }
    // One box is not enough: the other text says so, and nothing is sent.
    await tick(page, 'I agree to version 3 of the testimony consent.');
    await page.getByRole('button', CONTINUE).click();
    const principles = page.locator('[data-agreement="sharing-principles"]');
    await expect(principles).toContainText('Tick the box to continue.');
    await expect(principles.getByRole('checkbox')).toBeFocused();
    expect(await me.agreed()).toEqual([]);
    await tick(
      page,
      'I have read and will follow version 1 of the sharing principles.',
    );
    await page.getByRole('button', CONTINUE).click();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/about`);
    await expect(banner).toHaveCount(0);
    expect(await me.agreed()).toEqual([
      { document: 'testimony-consent', version: 3 },
      { document: 'sharing-principles', version: 1 },
    ]);
  });

  test('someone who never agreed to the testimony consent sees no banner', async ({
    page,
    request,
  }) => {
    await person(page, request, {});
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('[data-consent-banner]')).toHaveCount(0);
  });

  test('the privacy notice and terms keep every version from 0 (REQ-CON-045)', async ({
    page,
  }) => {
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Privacy notice',
    );
    await expect(page.locator('[data-legal-version]')).toHaveAttribute(
      'data-legal-version',
      '1',
    );
    const others = page.locator('[data-document-versions]');
    await expect(
      others.getByRole('heading', { name: 'Previous versions' }),
    ).toBeVisible();
    await others.getByRole('link', { name: /^Version 0,/ }).click();
    await expect(page).toHaveURL(/\/privacy\/versions\/0$/);
    await expect(page.getByRole('note')).toContainText(
      'This is an earlier version',
    );
    await expect(page.getByRole('main')).not.toContainText('Donations');
    await expect(
      others.getByRole('link', { name: /^Version 1 \(latest\)/ }),
    ).toHaveAttribute('href', '/privacy');
    expect((await page.goto('/terms/versions/0'))?.status()).toBe(200);
    await expect(page.locator('[data-legal-version]')).toHaveAttribute(
      'data-legal-version',
      '0',
    );
    await page.goto('/terms/versions/9');
    await expectNotFoundPage(page);
  });

  test('/admin/consent: edit, see the redline and preview, confirm, and save the next version (REQ-CON-029, REQ-CON-030)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    // The tabs' first look at the privacy notice (version 1) answers only after the save below:
    // its tab must still show the saved version 2 then.
    let saved: () => void = () => undefined;
    const afterSave = new Promise<void>((resolve) => (saved = resolve));
    let held = false;
    await page.route(
      '**/v1/admin/legal-documents/privacy-notice/versions',
      async (route) => {
        if (held || route.request().method() !== 'GET') return route.fallback();
        held = true;
        const response = await route.fetch();
        await afterSave;
        await route.fulfill({ response });
      },
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    await page.getByRole('tab', { name: 'Privacy notice' }).click();
    await expect(page.locator('[data-current-version]')).toContainText(
      'Current: version 1',
    );
    await page.getByText('See all versions').click();
    await expect(page.locator('[data-versions] [data-version]')).toHaveCount(2);
    // An open/close section opens and closes from the keyboard: Enter, then Space.
    const howTo = page.locator('summary', { hasText: 'How to format it' });
    const cheatSheet = page.locator('[data-cheat-sheet]');
    await expect(cheatSheet).toBeHidden();
    await howTo.focus();
    await page.keyboard.press('Enter');
    await expect(cheatSheet).toBeVisible();
    await expect(howTo.locator('..')).toHaveAttribute('open', '');
    await page.keyboard.press('Space');
    await expect(cheatSheet).toBeHidden();
    const text = page.getByLabel('New text (version 2) · Markdown');
    await text.fill(`${await text.inputValue()}\n\nOne more paragraph.`);
    await expect(page.locator('[data-redline] ins')).toHaveText(
      '[added: One more paragraph.]',
    );
    await expect(page.locator('[data-preview]')).toContainText(
      'One more paragraph.',
    );
    await page.getByRole('button', { name: 'Save as version 2…' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toHaveAccessibleName(
      'Save version 2 of privacy notice?',
    );
    await expect(confirm).toContainText(
      'It can’t be changed or deleted after saving.',
    );
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    // Focus goes back to the Save button that opened the step.
    await expect(
      page.getByRole('button', { name: 'Save as version 2…' }),
    ).toBeFocused();
    await page.getByRole('button', { name: 'Save as version 2…' }).click();
    await confirm.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('[data-publish-status="done"]')).toHaveText(
      'Saved version 2. It’s in force now.',
    );
    await expect(page.locator('[data-current-version]')).toContainText(
      'Current: version 2',
    );
    await expect(
      page.getByRole('tab', { name: 'Privacy notice' }),
    ).toContainText('v2 · ');
    const late = page.waitForResponse(
      (r) =>
        r.url().endsWith('/v1/admin/legal-documents/privacy-notice/versions') &&
        r.request().method() === 'GET',
    );
    saved();
    await late;
    await expect(
      page.getByRole('tab', { name: 'Privacy notice' }),
    ).toContainText('v2 · ');
  });

  test('/admin/consent: the sharing principles are saved as their next version, and no version links to a page (REQ-CON-061, REQ-CON-062, REQ-CON-029)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    await page.goto(
      `${WEB_SIGNED_IN_URL}/admin/consent?text=sharing-principles`,
    );
    await expect(
      page.getByRole('heading', { level: 2, name: 'Sharing principles' }),
    ).toBeVisible();
    await expect(page.locator('[data-current-version]')).toContainText(
      'Current: version 1',
    );
    await expect(
      page
        .locator('[data-preview]')
        .getByRole('heading', { name: '1. Biblical Integrity' }),
    ).toBeVisible();
    const text = page.getByLabel('New text (version 2) · Markdown');
    await text.fill(`${await text.inputValue()}\n\nOne more paragraph.`);
    await page.getByRole('button', { name: 'Save as version 2…' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toHaveAccessibleName(
      'Save version 2 of sharing principles?',
    );
    await confirm.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('[data-publish-status="done"]')).toHaveText(
      'Saved version 2. It’s in force now.',
    );
    await expect(
      page.getByRole('tab', { name: 'Sharing principles' }),
    ).toContainText('v2 · ');
    await page.getByText('See all versions').click();
    const versions = page.locator('[data-versions="sharing-principles"]');
    await expect(versions.locator('[data-version]')).toHaveCount(3);
    await expect(versions.getByRole('link')).toHaveCount(0);
  });

  // Joel, 2026-11-17: underlined tabs with each text's current version and date, and
  // the chosen text in the address.
  test('/admin/consent: tabs give each text’s version and date, and the address keeps the text (REQ-CON-033, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    // The fixtures' dates are in October 2026; the year shows only outside the current one, in
    // UK time. The browser's clock is pinned so the runner's date and time zone don't matter.
    const now = new Date('2026-11-17T12:00:00Z');
    await page.clock.setFixedTime(now);
    const londonYear = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      timeZone: 'Europe/London',
    }).format(now);
    const when = (day: number) =>
      londonYear === '2026' ? `${day} Oct` : `${day} Oct 2026`;
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    const tab = (name: string) => page.getByRole('tab', { name });
    await expect(tab('Terms of use')).toContainText(`v2 · ${when(20)}`);
    await expect(tab('Testimony consent')).toContainText(`v3 · ${when(22)}`);
    await expect(tab('Social media sharing')).toContainText(`v1 · ${when(15)}`);
    await expect(tab('Privacy notice')).toContainText(`v1 · ${when(25)}`);
    await expect(tab('Sharing principles')).toContainText(`v1 · ${when(28)}`);
    await expect(tab('Terms of use')).toHaveAttribute('aria-selected', 'true');

    await tab('Privacy notice').click();
    await expect(page).toHaveURL(/\/admin\/consent\?text=privacy-notice$/);
    await expect(tab('Privacy notice')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      page.getByRole('heading', { level: 2, name: 'Privacy notice' }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Privacy notice' }),
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/consent$/);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Terms of use' }),
    ).toBeVisible();
    await expect(tab('Terms of use')).toHaveAttribute('aria-selected', 'true');

    // Arrow keys move between the tabs; an unknown text is the terms of use.
    await tab('Terms of use').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab('Testimony consent')).toBeFocused();
    await expect(page).toHaveURL(/\?text=testimony-consent$/);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent?text=nonsense`);
    await expect(tab('Terms of use')).toHaveAttribute('aria-selected', 'true');

    // Phones: two to a row; from 768 px one row.
    const boxes = await Promise.all(
      [
        'Terms of use',
        'Testimony consent',
        'Social media sharing',
        'Privacy notice',
        'Sharing principles',
      ].map(async (name) => {
        const box = await tab(name).boundingBox();
        if (!box) throw new Error('not rendered');
        return box;
      }),
    );
    const rows = new Set(boxes.map((b) => Math.round(b.y))).size;
    expect(rows).toBe((page.viewportSize()?.width ?? 0) < 768 ? 3 : 1);
  });

  test('/admin/get-ready: the guidelines and the questions are edited as the consent texts are, with the subjects opening in the preview (REQ-ADM-046, REQ-CON-029)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/get-ready`);
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(0)).toContainText(/^Preparation guidelinesv0 · /);
    await expect(tabs.nth(1)).toContainText(/^Questions to guide youv1 · /);
    const preview = page.locator('[data-preview]');
    const text = page.getByLabel('New text (version 1) · Markdown');
    await text.fill('First words.\n\n## Lighting\n\n- **A tip.** Its text.');
    await expect(preview.getByText('First words.')).toBeVisible();
    await expect(preview.getByText('Its text.')).toBeHidden();
    await preview.getByText('Lighting', { exact: true }).click();
    await expect(preview.getByText('Its text.')).toBeVisible();

    await tabs.nth(1).click();
    await expect(page).toHaveURL(/\?text=guiding-questions$/);
    const questions = page.getByLabel('New text (version 2) · Markdown');
    await questions.fill('1. Only this one?');
    await expect(preview.locator('ol > li')).toHaveText(['Only this one?']);
    await page.getByRole('button', { name: 'Save as version 2…' }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Save' })
      .click();
    await expect(page.locator('[data-publish-status="done"]')).toHaveText(
      'Saved version 2. It’s in force now.',
    );
    await expect(tabs.nth(1)).toContainText('v2 · ');
  });

  test('/admin/consent: another admin saved first, so nothing is saved and it asks to reload (REQ-SAV-001, REQ-ADM-041)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {}, 'admin');
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    await expect(page.locator('[data-current-version]')).toContainText(
      'Current: version 2',
    );
    // The terms of use's version 3, saved by someone else after this page loaded.
    const theirs = await request.post(
      `${STUB_USER_URL}/v1/admin/legal-documents/terms-of-use/versions`,
      {
        headers: {
          authorization: `Bearer ${fixtureToken(me.id)}`,
        },
        data: { version: 3, content: 'Their text.' },
      },
    );
    expect(theirs.status()).toBe(201);
    const text = page.getByLabel('New text (version 3) · Markdown');
    await text.fill(`${await text.inputValue()}\n\nMine.`);
    await page.getByRole('button', { name: 'Save as version 3…' }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Save' })
      .click();
    const stale = page.locator('[data-publish-status="stale"]');
    await expect(stale).toContainText(
      'Someone else saved version 3 of the terms of use while you were editing',
    );
    await stale.getByRole('button', { name: 'Reload' }).click();
    await expect(page.locator('[data-current-version]')).toContainText(
      'Current: version 3',
    );
    await expect(
      page.getByLabel('New text (version 4) · Markdown'),
    ).toHaveValue('Their text.');
  });

  test('/admin/consent: a save that fails says why, with that call’s reference (REQ-ERR-010, REQ-ERR-051)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    await failWith(
      page,
      '**/v1/admin/legal-documents/*/versions',
      {
        title: 'Internal server error',
        status: 500,
        cause: 'TypeError: it broke',
      },
      'POST',
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    const text = page.getByLabel('New text (version 3) · Markdown');
    await text.fill('Mine.');
    await page.getByRole('button', { name: 'Save as version 3…' }).click();
    const call = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().includes('/legal-documents/'),
    );
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Save' })
      .click();
    const sent = referenceSent(await call);
    const error = page.locator('[data-publish-status="error"]');
    await expect(error).toHaveText(
      withReference(
        'Version 3 couldn’t be saved. TypeError: it broke. Internal server error (500)',
      ),
    );
    expect(await referenceShown(error)).toBe(sent);
  });
});

// Every device: the new pages fit, with 44 px targets (200% text: text-zoom.e2e.ts).
test.describe('layout', () => {
  for (const [name, seed, path, prefix] of [
    ['first terms', { terms: null }, '/consent/terms', 'unaccepted'],
    ['changed terms', { terms: 0 }, '/consent/terms', ''],
    ['testimony consent', { testimony: 1 }, '/consent/testimony', ''],
    [
      'both story texts',
      { testimony: 1, principles: 0 },
      '/consent/testimony',
      '',
    ],
    ['admin consent', {}, '/admin/consent', 'admin'],
    ['admin get ready', {}, '/admin/get-ready', 'admin'],
  ] as const) {
    test(`${name}: fits, with its targets`, async ({ page, request }) => {
      await person(page, request, seed, prefix);
      await page.goto(`${WEB_SIGNED_IN_URL}${path}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if (path.startsWith('/admin/')) {
        await expect(page.locator('[data-preview]')).toBeVisible();
      } else {
        const texts = page.locator('[data-agreement]');
        await expect(texts).toHaveCount(name === 'both story texts' ? 2 : 1);
        // Opened, and for a changed text with what changed shown, it still fits.
        for (const text of await texts.all()) {
          await text.locator('[data-folded-text] summary').click();
          if (name !== 'first terms') await text.getByRole('switch').click();
          await expect(text.locator('[data-folded-text]')).toHaveAttribute(
            'open',
          );
        }
      }
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
    });
  }

  // Joel, 2026-11-14: on desktop (1280 px and up) the edit box and the preview take twice the
  // standard content width (800 px) between them, each still within it; phones and tablets keep
  // the standard column.
  test('admin consent: the edit box and preview take double width on desktop only (REQ-CON-031)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    const panes = page.locator('[data-editor-panes]');
    await expect(panes).toBeVisible();
    const width = page.viewportSize()?.width ?? 0;
    const panesBox = await panes.boundingBox();
    const edit = await panes.locator('> div').first().boundingBox();
    const preview = await page.locator('[data-preview]').boundingBox();
    if (!panesBox || !edit || !preview) throw new Error('not rendered');
    if (width >= 1280) {
      // Up to twice 800 px, less the page's padding; the screen's width where it's narrower.
      expect(panesBox.width).toBeGreaterThan(1100);
      expect(panesBox.width).toBeLessThanOrEqual(1520);
      expect(edit.width).toBeLessThanOrEqual(800);
      expect(preview.width).toBeLessThanOrEqual(800);
      expect(preview.x).toBeGreaterThan(edit.x + edit.width); // side by side
    } else {
      expect(panesBox.width).toBeLessThanOrEqual(800);
    }
  });

  // Joel, 2026-11-17: from 768 px (tablets and desktops) the edit box is as tall as its whole
  // text, so it never scrolls inside (the page does); phones keep 20 rows and scroll inside.
  test('admin consent: the edit box grows to its whole text on tablets and desktops only (REQ-CON-032)', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'admin');
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    const text = page.getByLabel('New text (version 3) · Markdown');
    await expect(text).toBeVisible();
    const size = () =>
      text.evaluate((el) => ({
        scroll: el.scrollHeight,
        client: el.clientHeight,
      }));
    const lines = (n: number, word: string) =>
      Array.from({ length: n }, (_, i) => `${word} ${i + 1}.`).join('\n\n');
    const fixed = await size();
    await text.fill(lines(60, 'A long paragraph'));
    const long = await size();
    await text.press('End');
    await text.pressSequentially('\n\nMore.\n\nAnd more.\n\nAnd more again.');
    const longer = await size();
    if ((page.viewportSize()?.width ?? 0) >= 768) {
      expect(long.scroll).toBeLessThanOrEqual(long.client);
      expect(long.client).toBeGreaterThan(fixed.client);
      expect(longer.scroll).toBeLessThanOrEqual(longer.client);
      expect(longer.client).toBeGreaterThan(long.client);
    } else {
      expect(long.client).toBe(fixed.client);
      expect(longer.client).toBe(fixed.client);
      expect(long.scroll).toBeGreaterThan(long.client); // scrolls inside
    }
    await expectNoHorizontalOverflow(page);
  });

  // Typing near the end of a box taller than the preview must not move the page: no jump while
  // the box is measured, and no smooth scroll back (Codex review of the full-height box).
  test('admin consent: typing at the end of a long text keeps the page still on tablets and desktops', async ({
    page,
    request,
  }) => {
    test.skip(
      (page.viewportSize()?.width ?? 0) < 768,
      'the box only grows from 768 px',
    );
    await person(page, request, {}, 'admin');
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/consent`);
    const text = page.getByLabel('New text (version 3) · Markdown');
    await expect(text).toBeVisible();
    // Setting up, the browser scrolls the caret into view (fill puts it at the end, far below
    // the screen). With the site's smooth scrolling that is an animation of a second or more,
    // which can still be running when the page is put in place below, and then carries the page
    // on to the caret during the frames being checked (seen in CI under load). So the set-up
    // scrolls instantly; the site's smooth scrolling is back before the key is pressed.
    const html = page.locator('html');
    await html.evaluate((el) => (el.style.scrollBehavior = 'auto'));
    await text.fill(`Top\n${'\n'.repeat(200)}Bottom`);
    // The preview and redline follow the text a moment later; wait for them to settle.
    await expect(page.locator('[data-preview]')).toHaveText(
      /^\s*Top\s*Bottom\s*$/,
    );
    await text.evaluate((el: HTMLTextAreaElement) => {
      el.setSelectionRange(el.value.length, el.value.length);
      const box = el.getBoundingClientRect();
      window.scrollTo({
        top: window.scrollY + box.bottom - window.innerHeight / 2,
        behavior: 'instant',
      });
    });
    await html.evaluate((el) => (el.style.scrollBehavior = ''));
    await expect(html).toHaveCSS('scroll-behavior', 'smooth');
    // Scrolling (and putting the caret at the end) can take a frame to land: wait until the
    // page holds still for a few frames.
    const before = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let last = window.scrollY;
          let still = 0;
          const next = () => {
            still = window.scrollY === last ? still + 1 : 0;
            last = window.scrollY;
            if (still >= 3) resolve(last);
            else requestAnimationFrame(next);
          };
          requestAnimationFrame(next);
        }),
    );
    expect(before).toBeGreaterThan(0);
    await page.keyboard.type('x');
    // scrollY on each of the next frames, long enough to see any smooth scroll.
    const frames = await page.evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          const seen: number[] = [window.scrollY];
          const next = () => {
            seen.push(window.scrollY);
            if (seen.length >= 20) resolve(seen);
            else requestAnimationFrame(next);
          };
          requestAnimationFrame(next);
        }),
    );
    await expect(text).toHaveValue(/Bottomx$/);
    for (const y of frames) expect(Math.abs(y - before)).toBeLessThanOrEqual(1);
  });
});
