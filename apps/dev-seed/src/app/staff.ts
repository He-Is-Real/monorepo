import { RefusedError } from './config';

/**
 * Dev's two staff test accounts, a Moderator and an Admin (DVT1), so automated tests on dev can
 * act as staff. A `+clerk_test` address gets no email, and Clerk's development instances accept
 * one fixed, public code for it, so anyone who knows the address can sign in: the address is the
 * secret. OpenTofu makes each one with a long random part, straight into Secret Manager
 * (modules/gcp/test_staff.tf). Never log one or put it in an error.
 *
 * Every reset puts both accounts right: here in Clerk, then on the staff list (seed.ts). They
 * can exist in dev only: dev-seed runs nowhere else (config.ts), the reset refuses another
 * database, and this refuses a Clerk key that isn't a development instance's.
 */
export type StaffRole = 'Moderator' | 'Admin';

/** The Secret Manager secret holding each account's address. */
export const STAFF_EMAIL_SECRETS: Record<StaffRole, string> = {
  Moderator: 'test-moderator-email',
  Admin: 'test-admin-email',
};

/** What every test address ends with; no real staff address does. */
export const TEST_STAFF_SUFFIX = '+clerk_test@heisreal.today';
const TEST_STAFF_EMAIL = /^[a-z0-9]{40}\+clerk_test@heisreal\.today$/;

/** A staff test address from its secret's value; refuses (without the value) anything else. */
export function testStaffEmail(role: StaffRole, value: string): string {
  if (!TEST_STAFF_EMAIL.test(value)) {
    throw new RefusedError(
      `${STAFF_EMAIL_SECRETS[role]} isn't a ${TEST_STAFF_SUFFIX} address with a 40-character random part`,
    );
  }
  return value;
}

export interface StaffAccount {
  email: string;
  role: StaffRole;
  clerkUserId: string;
}

const API = 'https://api.clerk.com/v1';
const TIMEOUT_MS = 15_000;
const CLERK_USER_ID = /^user_[A-Za-z0-9]{1,64}$/;
const ROLES: StaffRole[] = ['Moderator', 'Admin'];
/** Finds the account again on the next reset, whatever its address was then. */
const externalId = (role: StaffRole) => `dev-seed-${role.toLowerCase()}`;

interface ClerkUser {
  id: string;
  email_addresses?: {
    email_address: string;
    verification?: { status?: string } | null;
  }[];
}

/**
 * Makes sure each role's account exists in Clerk with its address and role. An account left with
 * an older address (the secret was rotated) is deleted, so the old address stops working. An
 * account is made with a verified address and a name, which the site shows in place
 * of the address.
 */
export async function ensureStaffAccounts(
  key: string,
  emails: Record<StaffRole, string>,
  fetcher: typeof fetch = fetch,
): Promise<StaffAccount[]> {
  if (!key.startsWith('sk_test_')) {
    throw new RefusedError(
      "the Clerk key isn't a development instance's (sk_test_), so no staff test account is made",
    );
  }
  const clerk = async (method: string, path: string, body?: object) => {
    const res = await fetcher(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      // The key goes to Clerk's API only, never on to wherever a redirect points.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Clerk's own message may quote the address, so only the status is kept.
    if (!res.ok) throw new Error(`Clerk ${method} answered ${res.status}`);
    return (await res.json()) as unknown;
  };

  const accounts: StaffAccount[] = [];
  for (const role of ROLES) {
    const email = testStaffEmail(role, emails[role]);
    const found = (await clerk(
      'GET',
      `/users?${new URLSearchParams({ external_id: externalId(role) })}`,
    )) as ClerkUser[];
    const current = found.find((u) => hasVerified(u, email));
    for (const old of found) {
      if (old !== current) await clerk('DELETE', `/users/${idOf(old)}`);
    }
    const public_metadata = { role };
    if (current) {
      await clerk('PATCH', `/users/${idOf(current)}/metadata`, {
        public_metadata,
      });
    }
    const user =
      current ??
      ((await clerk('POST', '/users', {
        external_id: externalId(role),
        email_address: [email],
        first_name: 'Test',
        last_name: role,
        // Signs in with the emailed code only; the instance allows accounts without a password.
        skip_password_requirement: true,
        public_metadata,
      })) as ClerkUser);
    accounts.push({ email, role, clerkUserId: idOf(user) });
  }
  return accounts;
}

const hasVerified = (user: ClerkUser, email: string) =>
  (user.email_addresses ?? []).some(
    (a) => a.email_address === email && a.verification?.status === 'verified',
  );

function idOf(user: ClerkUser): string {
  if (!CLERK_USER_ID.test(user.id)) {
    throw new Error('Clerk answered a user without a valid id');
  }
  return user.id;
}
