/// <reference lib="dom" />
// DOM types: the sign-in runs inside the page.
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { expect, type Page } from '@heisreal/policy-watch';
import { DEV_PROJECT } from '../src/app/config';
import {
  STAFF_EMAIL_SECRETS,
  type StaffRole,
  testStaffEmail,
} from '../src/app/staff';
import { asPerson } from './share-story';

// Signs a test in to dev as a staff member (DVT1), with nobody clicking. Use it from any test that
// `playwright.config.ts`'s `staff` project or the developer config runs.
//
// The account's address is the secret (src/app/staff.ts) and this repository's CI logs are
// public. So the address never goes into a form field, where Playwright's call log, page snapshot
// or trace would hold it: it goes to Clerk's own browser API, inside the page, and only Clerk's error
// code comes back. Keep it out of your assertions too: for staff, a story's history and the Staff
// page show it.

/** Clerk's development instances accept this code for every `+clerk_test` address. */
const TEST_CODE = '424242';

const addresses = new Map<StaffRole, Promise<string>>();

/** The role's address, from Secret Manager: CI's ci-dev-tester, or your gcloud ADC (read once). */
function staffAddress(role: StaffRole): Promise<string> {
  let address = addresses.get(role);
  if (!address) {
    address = new SecretManagerServiceClient()
      .accessSecretVersion({
        name: `projects/${DEV_PROJECT}/secrets/${STAFF_EMAIL_SECRETS[role]}/versions/latest`,
      })
      .then(([version]) =>
        testStaffEmail(role, version.payload?.data?.toString() ?? ''),
      );
    addresses.set(role, address);
  }
  return address;
}

/**
 * Next preloads the links in view on each page opened (28 requests on a review page), and web
 * counts them per visitor address (`webPages`, libs/http/src/lib/rate-limit/limits.ts). All the tests
 * come from one address, and the staff tests run last: with their preloads a run went over the limit,
 * and web refused a page. They follow no link, so nothing they check is lost.
 */
async function dropLinkPreloads(page: Page) {
  await page.route(/[?&]_rsc=/, (route) =>
    route.request().headers()['next-router-prefetch']
      ? route.abort()
      : route.fallback(),
  );
}

/** Signs `page` in to dev as the Moderator or the Admin test account. */
export async function signInAsStaff(
  page: Page,
  role: StaffRole,
): Promise<void> {
  await dropLinkPreloads(page);
  await signInByCode(page, await staffAddress(role));
  const account = await asPerson(page, '/v1/account');
  expect(account.status, 'the staff test account at api-user').toBe(200);
  expect(
    account.body.role,
    'the staff test account’s role ("Reset dev data" puts it right)',
  ).toBe(role);
}

interface ClerkSignIn {
  supportedFirstFactors?: { strategy: string; emailAddressId?: string }[];
  prepareFirstFactor(p: object): Promise<unknown>;
  attemptFirstFactor(
    p: object,
  ): Promise<{ status: string; createdSessionId: string | null }>;
}
interface BrowserClerk {
  loaded?: boolean;
  client: { signIn: { create(p: object): Promise<ClerkSignIn> } };
  setActive(p: { session: string | null }): Promise<void>;
}

/** Signs in with an emailed code through Clerk's browser API; fails with Clerk's code alone. */
export async function signInByCode(page: Page, address: string) {
  await page.goto('/about');
  await page.waitForFunction(
    () => (window as unknown as { Clerk?: BrowserClerk }).Clerk?.loaded,
  );
  const problem = await page.evaluate(
    async ({ identifier, code }) => {
      const clerk = (window as unknown as { Clerk: BrowserClerk }).Clerk;
      try {
        const signIn = await clerk.client.signIn.create({ identifier });
        const factor = signIn.supportedFirstFactors?.find(
          (f) => f.strategy === 'email_code',
        );
        if (!factor) return 'no email code offered';
        await signIn.prepareFirstFactor(factor);
        const done = await signIn.attemptFirstFactor({
          strategy: 'email_code',
          code,
        });
        if (done.status !== 'complete') return done.status;
        await clerk.setActive({ session: done.createdSessionId });
        return null;
      } catch (err) {
        return (
          (err as { errors?: { code?: string }[] }).errors?.[0]?.code ??
          'an error without a Clerk code'
        );
      }
    },
    { identifier: address, code: TEST_CODE },
  );
  expect(problem, 'Clerk refused the sign-in').toBeNull();
}
