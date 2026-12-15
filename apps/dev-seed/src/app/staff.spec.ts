import { RefusedError } from './config';
import { ensureStaffAccounts, type StaffRole } from './staff';

const address = (c: string) => `${c.repeat(40)}+clerk_test@heisreal.today`;
const EMAILS = { Moderator: address('m'), Admin: address('a') };

interface User {
  id: string;
  external_id: string;
  email: string;
  role: string | null;
}

/** Clerk's Backend API as far as dev-seed uses it, in memory. */
class FakeClerk {
  users: User[] = [];
  calls = 0;
  /** Answers every call with this status, quoting what it was sent, as Clerk's errors do. */
  failWith = 0;
  private made = 0;

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    this.calls++;
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const answer = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status });
    if (this.failWith) return answer({ sent: body }, this.failWith);
    const json = (u: User) => ({
      id: u.id,
      email_addresses: [
        { email_address: u.email, verification: { status: 'verified' } },
      ],
    });
    const id = /\/users\/(user_\w+)/.exec(url.pathname)?.[1];
    switch (init?.method) {
      case 'GET':
        return answer(
          this.users
            .filter(
              (u) => u.external_id === url.searchParams.get('external_id'),
            )
            .map(json),
        );
      case 'POST': {
        const user = {
          id: `user_${++this.made}`,
          external_id: body.external_id,
          email: body.email_address[0],
          role: body.public_metadata.role,
        };
        this.users.push(user);
        return answer(json(user));
      }
      case 'PATCH': {
        const user = this.users.find((u) => u.id === id) as User;
        user.role = body.public_metadata.role;
        return answer(json(user));
      }
      case 'DELETE':
        this.users = this.users.filter((u) => u.id !== id);
        return answer({ deleted: true });
    }
    return answer({}, 404);
  }) as typeof fetch;

  get staff() {
    return this.users.map(({ email, role }) => ({ email, role }));
  }
}

describe('dev’s staff test accounts in Clerk (REQ-DEVS-006)', () => {
  let clerk: FakeClerk;
  beforeEach(() => {
    clerk = new FakeClerk();
  });
  const ensure = (emails: Record<StaffRole, string> = EMAILS) =>
    ensureStaffAccounts('sk_test_fake', emails, clerk.fetch);
  const both = [
    { email: EMAILS.Moderator, role: 'Moderator' },
    { email: EMAILS.Admin, role: 'Admin' },
  ];

  it('makes a Moderator and an Admin once, and gives a lost role back', async () => {
    const made = await ensure();
    expect(clerk.staff).toEqual(both);
    clerk.users[0].role = null;
    expect(await ensure()).toEqual(made);
    expect(clerk.staff).toEqual(both);
  });

  it('deletes the account of a rotated address, so the old address no longer works', async () => {
    await ensure();
    await ensure({ ...EMAILS, Admin: address('b') });
    expect(clerk.staff).toEqual([
      both[0],
      { email: address('b'), role: 'Admin' },
    ]);
  });

  it('refuses a production Clerk key before any call', async () => {
    await expect(
      ensureStaffAccounts('sk_live_fake', EMAILS, clerk.fetch),
    ).rejects.toThrow(RefusedError);
    expect(clerk.calls).toBe(0);
  });

  it.each([
    ['a guessable address', 'moderator+clerk_test@heisreal.today'],
    ['a real staff address', 'joel@heisreal.today'],
  ])('refuses %s', async (_, email) => {
    await expect(ensure({ ...EMAILS, Moderator: email })).rejects.toThrow(
      RefusedError,
    );
    expect(clerk.users).toEqual([]);
  });

  it('never puts an address in an error', async () => {
    const message = (p: Promise<unknown>) =>
      p.then(
        () => 'no error',
        (err: Error) => `${err.message} ${err.stack}`,
      );
    clerk.failWith = 422;
    expect(await message(ensure())).toMatch(/Clerk GET answered 422/);
    const odd = `x${EMAILS.Admin}`;
    expect(await message(ensure({ ...EMAILS, Moderator: odd }))).not.toContain(
      EMAILS.Admin,
    );
  });
});
