import { expect, test } from '@heisreal/policy-watch';
import {
  clerkEmailBox,
  codeSent,
  expectClerkTargetsFullSize,
  expectFitsScreen,
} from './clerk-card';

// Signing in on the deployed dev site with the real Clerk dev instance (the test user lands on
// the terms of use step, plan 4e, without ticking it), then the browser's
// real cross-origin call to api-user: the account bootstrap (M2), with the person's session
// token (Clerk's RS256, `azp` = web's origin), allowed by api-user's CORS.
//
// Needs (README, "Dev behavioural tests"):
// - api-user on Cloud Run with web's origins in CORS_ALLOWED_ORIGINS and
//   CLERK_AUTHORIZED_PARTIES, and web's API_USER_URL (OpenTofu);
// - the Clerk test user below, created once on the dev instance. A `+clerk_test` address
//   gets no email: Clerk's development instances accept the fixed code 424242 for it. It's one of
//   dev-seed's newcomer accounts, so the reset before every run clears its agreements.
const TEST_USER = 'behavioural+clerk_test@example.com';
const TEST_CODE = '424242';
/** The account menu's button; on phones the one menu button, which holds the account too (PH1). */
const accountButton = /^(Account|Menu and account): /;

// Both viewports sign in as the same Clerk user: one after the other, never at once, so one
// sign-in can't race the other's (the config runs tests in parallel).
test.describe.configure({ mode: 'default' });

for (const viewport of [
  { width: 320, height: 568 },
  { width: 1280, height: 800 },
]) {
  test(`${viewport.width} px: a Clerk test user signs in, returns to the page, and api-user knows them`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(viewport);
    const web = new URL(baseURL ?? '').origin;
    await page.goto('/about');
    await page.getByRole('link', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/sign-in\?redirect_url=%2Fabout/);

    await (await clerkEmailBox(page)).fill(TEST_USER);
    const sent = codeSent(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    // Email code: the code boxes take the fixed test code.
    await expect(page.getByText(/check your email for a code/i)).toBeVisible();
    await expect(page.getByLabel(/verification code/i)).toBeVisible();
    // The code step's controls (Edit, the code, Resend, another method) are full size too, and
    // the page's "Welcome" stays its only h1.
    await expectClerkTargetsFullSize(page);
    await expectFitsScreen(page, viewport.width);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText([
      'Welcome',
    ]);
    const bootstrap = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/v1/account' &&
        r.request().method() === 'GET',
      { timeout: 45_000 },
    );
    expect((await sent).ok()).toBe(true);
    await page.keyboard.type(TEST_CODE);

    // The step follows api-user's answer, which can take a while from a cold start.
    const response = await bootstrap;
    // Signed in. The test user never agrees to the terms of use, so the header sends them to
    // the terms step (plan 4e), set to return to where they started; its one box is left
    // unticked, so every run sees the same.
    await expect(page).toHaveURL(`${web}/consent/terms?redirect_url=%2Fabout`);
    await expect(
      page.getByRole('button', { name: accountButton }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Welcome to He Is Real Today' }),
    ).toBeVisible();
    // One box: 18+ is part of the terms. Nothing to tick for the privacy notice, only a link.
    await expect(page.getByRole('main').getByRole('checkbox')).toHaveCount(1);
    await expect(
      page.getByRole('main').getByRole('checkbox', {
        name: 'I am 18 or over and agree to the terms of use.',
      }),
    ).not.toBeChecked();
    await expect(
      page.getByRole('main').getByRole('link', { name: /privacy notice/i }),
    ).toBeVisible();

    expect(new URL(response.url()).origin).not.toBe(web);
    expect(response.request().headers()['authorization']).toMatch(/^Bearer ey/);
    expect(response.status()).toBe(200);
    expect(response.headers()['access-control-allow-origin']).toBe(web);
    expect(await response.json()).toMatchObject({
      role: 'User',
      version: null,
      termsOfUse: {
        agreed: null,
        latestVersion: expect.any(Number),
        upToDate: false,
      },
      testimonyConsent: {
        agreed: null,
        latestVersion: expect.any(Number),
        upToDate: false,
      },
      sharingPrinciples: {
        agreed: null,
        latestVersion: expect.any(Number),
        upToDate: false,
      },
    });

    // One Clerk session for the whole page: the terms step sees the person the header
    // shows, so they can agree, not "You're signed out".
    await expect(
      page.getByRole('main').getByRole('button', { name: 'Continue' }),
    ).toBeEnabled();
    await expect(page.getByText('You’re signed out.')).toHaveCount(0);

    // The step has no way out of its own (plan 4e): signing out from the header's menu
    // goes home, signed out, and the next page load forgets what the submit flow kept in the tab
    // (account-control.tsx).
    await page.evaluate(() =>
      sessionStorage.setItem('heisreal:share:user_x:new', '{}'),
    );
    await page.getByRole('button', { name: accountButton }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(`${web}/`);
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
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
}
