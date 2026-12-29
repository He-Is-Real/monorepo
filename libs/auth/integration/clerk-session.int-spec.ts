import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { runWithEvent, startEvent } from '@heisreal/logging/event';
import {
  createPeople,
  ERASE,
  rows,
  run,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import type { Request } from 'express';
import type { Surreal } from 'surrealdb';
import {
  ApiAdminAuthenticator,
  ApiUserAuthenticator,
} from '../src/lib/clerk-authenticator';
import { parseClerkConfig } from '../src/lib/clerk-config';
import { PersonSessions } from '../src/lib/person';
import { newTestClerk, type TestClerk } from '../src/testing';

/**
 * Task 0.5 end to end on SurrealDB 3.2.4: a token verified by `libs/auth` opens the person's
 * own database session. The stand-in Clerk key is the one the harness pins as the
 * database's `clerk_jwt_public_key`, exactly as OpenTofu pins the dev instance's.
 */
describe('Clerk sign-in → person session', () => {
  let t: TestDatabase;
  let clerk: TestClerk;
  let apiUser: Surreal;
  let apiAdmin: Surreal;
  let migrator: Surreal;
  let config: ReturnType<typeof parseClerkConfig>;

  const request = (token: string) =>
    ({ headers: { authorization: `Bearer ${token}` } }) as Request;
  const usersFor = async (clerkUserId: string) =>
    rows(migrator, `SELECT id FROM user WHERE clerkUserId = $clerkUserId`, {
      clerkUserId,
    });

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    config = parseClerkConfig({
      issuer: clerk.issuer,
      publicKeyPem: clerk.publicKeyPem,
      authorizedParties: clerk.authorizedParty,
    });
    apiUser = await t.service('api_user');
    apiAdmin = await t.service('api_admin');
    migrator = await t.migrator();
    await createPeople(t, { ann: 'user_ann', mod: 'user_mod' });
  });
  afterAll(() => t?.close());

  describe('api-user', () => {
    it('creates a newcomer’s user row on api-user’s login, then runs as them', async () => {
      const auth = new ApiUserAuthenticator(config, apiUser);
      const people = new PersonSessions(apiUser, auth);
      expect(await usersFor('user_newcomer')).toHaveLength(0);

      const req = request(clerk.token('user_newcomer'));
      const seen = await people.run(req, async ({ session, user }) => ({
        user: String(user),
        rows: await rows(session, 'SELECT id, clerkUserId FROM user'),
      }));

      const [created] = await usersFor('user_newcomer');
      expect(seen.user).toBe(String(created['id']));
      // The person's session sees only their own row, and the row holds only the id.
      expect(seen.rows).toEqual([
        { id: created['id'], clerkUserId: 'user_newcomer' },
      ]);
    });

    it('signs in an existing person without creating another row', async () => {
      const auth = new ApiUserAuthenticator(config, apiUser);
      const people = new PersonSessions(apiUser, auth);
      const user = await people.run(
        request(clerk.token('user_ann')),
        async ({ user }) => String(user),
      );
      expect(user).toBe('user:ann');
      expect(await usersFor('user_ann')).toHaveLength(1);
    });

    it('marks only the request that makes the account as account.create (DASH-3)', async () => {
      const actionOf = async (clerkUserId: string) => {
        const event = startEvent('request', 'api-user');
        // A fresh authenticator each, so none is answered from another's cache.
        const auth = new ApiUserAuthenticator(config, apiUser);
        await runWithEvent(event, () =>
          auth.authenticate(request(clerk.token(clerkUserId))),
        );
        return event.get('action');
      };
      expect(await actionOf('user_signup')).toBe('account.create');
      expect(await actionOf('user_signup')).toBeUndefined();
      expect(await actionOf('user_ann')).toBeUndefined();
    });

    it('creates exactly one row when a newcomer’s first requests race', async () => {
      const events = Array.from({ length: 8 }, () =>
        startEvent('request', 'api-user'),
      );
      const results = await Promise.all(
        events.map((event) =>
          runWithEvent(event, () =>
            // A fresh authenticator each, so none is answered from another's cache.
            new ApiUserAuthenticator(config, apiUser).authenticate(
              request(clerk.token('user_racer')),
            ),
          ),
        ),
      );
      expect(results.every((r) => r.clerkUserId === 'user_racer')).toBe(true);
      expect(await usersFor('user_racer')).toHaveLength(1);
      // Only the request whose create won is the one that made the account (DASH-3).
      expect(
        events.filter((e) => e.get('action') === 'account.create'),
      ).toHaveLength(1);
    });

    // The authenticator's own verification (Codex review of #72): SurrealDB checks the
    // signature and ns/db, but not the expiry, audience (azp), issuer or role claim, so these
    // are refused here or nowhere. Nothing reaches the database.
    it('refuses bad tokens with 401 and creates no row', async () => {
      const auth = new ApiUserAuthenticator(config, apiUser);
      for (const token of [
        clerk.token('user_bad1', { exp: Math.floor(Date.now() / 1000) - 150 }),
        clerk.token('user_bad2', { azp: 'https://evil.example' }),
        clerk.token('user_bad3', { iss: 'https://other.clerk.accounts.dev' }),
        newTestClerk().token('user_bad4'),
        clerk.token('user_bad5', { role: undefined }),
      ]) {
        await expect(auth.authenticate(request(token))).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
      for (const id of [
        'user_bad1',
        'user_bad2',
        'user_bad3',
        'user_bad4',
        'user_bad5',
      ]) {
        expect(await usersFor(id)).toHaveLength(0);
      }
    });

    it('SurrealDB itself refuses a token our checks would accept but it can’t verify (wrong ns)', async () => {
      const auth = new ApiUserAuthenticator(config, apiUser);
      const people = new PersonSessions(apiUser, auth);
      await expect(
        people.run(
          request(clerk.token('user_ann', { ns: 'elsewhere' })),
          async () => 1,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('refuses an erased person’s still-valid token with 401, and creates no row (#44, D82)', async () => {
      await createPeople(t, { gone: 'user_gone' });
      await run(apiUser, ERASE, {
        clerkUserId: 'user_gone',
        reason: 'account_deleted',
      });
      // Erase, then the same token again and again (#44's reproduction): no row each time.
      for (let i = 0; i < 2; i++) {
        const auth = new ApiUserAuthenticator(config, apiUser);
        const people = new PersonSessions(apiUser, auth);
        await expect(
          people.run(request(clerk.token('user_gone')), async () => 1),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        await run(apiUser, ERASE, {
          clerkUserId: 'user_gone',
          reason: 'clerk_user_deleted',
        });
      }
      expect(await usersFor('user_gone')).toEqual([]);
      const [stub] = await rows(
        migrator,
        'SELECT clerkUserId, status FROM user:gone',
      );
      expect(stub['clerkUserId']).toBeUndefined();
      expect(stub['status']).toBe('deleted');
    });
  });

  describe('api-admin', () => {
    it('signs in a person who has a row, with their role, and creates none', async () => {
      const auth = new ApiAdminAuthenticator(config, apiAdmin);
      const people = new PersonSessions(apiAdmin, auth);
      const req = request(clerk.token('user_mod', { role: 'Moderator' }));
      expect(await auth.authenticate(req)).toMatchObject({
        clerkUserId: 'user_mod',
        role: 'Moderator',
      });
      expect(await people.run(req, async ({ user }) => String(user))).toBe(
        'user:mod',
      );
    });

    it('answers 403 for a person without a row, and never creates one', async () => {
      const auth = new ApiAdminAuthenticator(config, apiAdmin);
      await expect(
        auth.authenticate(
          request(clerk.token('user_stranger', { role: 'Admin' })),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(await usersFor('user_stranger')).toHaveLength(0);
    });
  });
});
