import { timedFetch } from '@heisreal/logging/event';
import type { SecretsService } from '@heisreal/secrets';

/**
 * Clerk's Backend API for staff roles (Joel 2026-11-11: "clerk as a source of truth and
 * the table just to make it easy for admins to say who is admin"). A staff member's role is their
 * Clerk `publicMetadata.role`, which the session token carries as `role` (infra/clerk/dev.json).
 * No invitations (S-7, Joel 2026-11-11): a person signs up as an ordinary user first, then an
 * Admin adds their email. The one place api-admin talks to Clerk, so tests can fake it.
 *
 * The key (`clerk-secret-key`) comes from Secret Manager when first needed, and again once it is
 * more than five minutes old (a rotated key is used without a redeploy). Never logged.
 */
export const STAFF_CLERK = Symbol('STAFF_CLERK');

/** A staff role as Clerk holds it; `null` is none (a User). */
export type StaffRole = 'Moderator' | 'Admin';

export interface StaffClerk {
  /** Whether a key is configured; when not, staff changes and the baseline step are off. */
  readonly enabled: boolean;
  /**
   * Makes `email`'s Clerk role `role` (or none): every Clerk user with that verified email gets it
   * in `publicMetadata.role`. With no such user nothing changes (`count` 0). Throws if Clerk can't
   * be reached or answers an error.
   */
  setRole(email: string, role: StaffRole | null): Promise<StaffClerkChange>;
  /**
   * The email of each Clerk user in `clerkUserIds` who has one, by Clerk id: a name for a page to
   * show. Empty while Clerk is off or can't be reached, so a page never fails for want of a name.
   */
  emails(clerkUserIds: string[]): Promise<Map<string, string>>;
}

/** What Clerk changed, for the log (no ids or emails): how many accounts got the role. */
export interface StaffClerkChange {
  count: number;
}

const API = 'https://api.clerk.com/v1';
const TIMEOUT_MS = 15_000;
export const SECRET_MAX_AGE_MS = 5 * 60_000;
const CLERK_USER_ID = /^user_[A-Za-z0-9]{1,64}$/;
const SECRET_NAME = /^[A-Za-z0-9_-]{1,255}$/;

type Secrets = Pick<SecretsService, 'get'>;
type Json = Record<string, unknown>;

export class ClerkStaffApi implements StaffClerk {
  constructor(
    private readonly secrets: Secrets,
    private readonly keySecret: string | null,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  get enabled(): boolean {
    return this.keySecret !== null;
  }

  async setRole(
    email: string,
    role: StaffRole | null,
  ): Promise<StaffClerkChange> {
    const users = list(
      await this.json('GET', `/users?${query({ email_address: email })}`),
    ).filter((u) => emailsOf(u).includes(email));
    // Ids checked before anything changes, so a bad answer changes nothing.
    const ids = users.map((user) => {
      const id = user['id'];
      if (typeof id !== 'string' || !CLERK_USER_ID.test(id)) {
        throw new Error('Clerk answered a user without a valid id');
      }
      return id;
    });
    for (const id of ids) {
      await this.json('PATCH', `/users/${id}/metadata`, {
        public_metadata: { role },
      });
    }
    return { count: ids.length };
  }

  async emails(clerkUserIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(clerkUserIds)].filter((id) =>
      CLERK_USER_ID.test(id),
    );
    const found = new Map<string, string>();
    if (!this.enabled || ids.length === 0) return found;
    const params = new URLSearchParams({ limit: String(ids.length) });
    for (const id of ids) params.append('user_id', id);
    try {
      for (const user of list(await this.json('GET', `/users?${params}`))) {
        const email = primaryEmailOf(user);
        if (email) found.set(String(user['id']), email);
      }
    } catch {
      // The call's status is already on the request's event (external.clerk).
    }
    return found;
  }

  private async json(
    method: 'GET' | 'PATCH',
    path: string,
    body?: object,
  ): Promise<unknown> {
    if (!this.keySecret) {
      throw new Error(
        "Clerk's Backend API is off (no CLERK_SECRET_KEY_SECRET)",
      );
    }
    const key = (
      await this.secrets.get(this.keySecret, 'latest', {
        maxAgeMs: SECRET_MAX_AGE_MS,
      })
    ).trim();
    if (!/^sk_(test|live)_/.test(key)) {
      throw new Error(`Secret ${this.keySecret} isn't a Clerk secret key`);
    }
    const res = await timedFetch('clerk', this.fetcher)(`${API}${path}`, {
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
    if (!res.ok) {
      throw new Error(`Clerk ${method} answered ${res.status}`);
    }
    const text = await res.text();
    return text ? (JSON.parse(text) as unknown) : null;
  }
}

const query = (params: Record<string, string>) =>
  new URLSearchParams(params).toString();

/** A list answer: a bare array, or `{ data: [...] }` (Clerk's paginated form). */
function list(value: unknown): Json[] {
  const items = Array.isArray(value)
    ? value
    : Array.isArray((value as Json | null)?.['data'])
      ? ((value as Json)['data'] as unknown[])
      : [];
  return items.filter((x): x is Json => !!x && typeof x === 'object');
}

/**
 * A Clerk user's verified email addresses, lower-case. Only verified ones count: someone who adds
 * a staff address to their own account without proving they own it never gets the role.
 */
function emailsOf(user: Json): string[] {
  const addresses = user['email_addresses'];
  if (!Array.isArray(addresses)) return [];
  return addresses.flatMap((raw) => {
    const a = (raw ?? {}) as Json;
    const verified =
      (a['verification'] as Json | null)?.['status'] === 'verified';
    return verified && typeof a['email_address'] === 'string'
      ? [a['email_address'].toLowerCase()]
      : [];
  });
}

/** The address Clerk holds as the user's main one, if it is verified; else their first verified one. */
function primaryEmailOf(user: Json): string | undefined {
  const verified = emailsOf(user);
  const addresses = user['email_addresses'];
  const primary = (Array.isArray(addresses) ? (addresses as Json[]) : []).find(
    (a) => a?.['id'] === user['primary_email_address_id'],
  )?.['email_address'];
  return typeof primary === 'string' && verified.includes(primary.toLowerCase())
    ? primary.toLowerCase()
    : verified[0];
}

/**
 * `CLERK_SECRET_KEY_SECRET` names the Backend API key's secret (the `gcp` root sets it). Unset
 * (local runs, tests): staff changes answer 502 and the baseline step is skipped.
 */
export function createStaffClerk(
  secrets: Secrets,
  env: Record<string, string | undefined> = process.env,
): StaffClerk {
  const name = env['CLERK_SECRET_KEY_SECRET']?.trim() ?? '';
  if (name !== '' && !SECRET_NAME.test(name)) {
    throw new Error('CLERK_SECRET_KEY_SECRET must be a secret name');
  }
  return new ClerkStaffApi(secrets, name === '' ? null : name);
}
