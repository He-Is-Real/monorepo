import type { Surreal } from 'surrealdb';
import { createHash } from 'node:crypto';
import { ERASE_NEVER_AGREED, NEVER_AGREED_DUE } from '../src';
import {
  outcome,
  publishVersion,
  rows,
  run,
  TestDatabase,
} from './support/harness';
import { approve, buildWorld, draft, ERASE, submit } from './support/world';

const fingerprint = (clerkUserId: string) =>
  createHash('sha256').update(clerkUserId).digest('hex');

/**
 * Joel 2026-11-28 RQ-58, 2026-11-29 NA-1: the nightly housekeeping erases an account that never
 * agreed to any version of the terms of use once it is 30 days old, with the "Delete my account"
 * erasure (fn::account::erase). The database lets housekeeping's login see and erase only such a
 * row; a person who agreed to an older version is never erased.
 */
describe('erasing accounts that never agreed to the terms, on housekeeping’s login', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  const truth = <T = unknown>(sql: string, vars?: Record<string, unknown>) =>
    rows<T>(migrator, sql, vars);
  /** The erasure's answer, [user, pending keys]: the transaction's second-to-last result. */
  const eraseNeverAgreed = async (id: string) =>
    (await run(housekeeping, ERASE_NEVER_AGREED, { id })).at(-2);
  /** fn::account::erase called directly, with a Clerk id, as ERASE_ACCOUNT does. */
  const eraseDirectly = async (clerkUserId: string) =>
    (
      await run(housekeeping, ERASE, {
        clerkUserId,
        reason: 'terms_never_agreed',
      })
    ).at(-2);
  /** A write housekeeping may not make: refused (an event's error) or not applied (empty). */
  const notApplied = async (sql: string, vars?: Record<string, unknown>) => {
    const r = await outcome(housekeeping, sql, vars);
    return r.ok ? r.result : [];
  };
  const userRow = (id: string) =>
    truth(
      `SELECT clerkUserId, status, termsOfUse FROM ONLY type::record('user', $id)`,
      { id },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    // Ann and Bob agree to everything; Bob's story is public and Ann hearts it.
    const { admin, ann } = await buildWorld(t);
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    await draft(ann, 'ann_two');
    await submit(ann, 'ann_two');
    await approve(admin, 'ann_two');
    const bob = await t.person('user_bob');
    await run(
      bob,
      `CREATE favourite:ulid() SET person = user:bob, story = story:ann_two`,
    );
    // The accounts the rule is about, aged as a data load would (a system user sets createdAt).
    await run(
      migrator,
      `CREATE user:due SET clerkUserId = 'user_due', createdAt = time::now() - 31d;
       CREATE user:young SET clerkUserId = 'user_young', createdAt = time::now() - 29d;
       CREATE user:outdated SET clerkUserId = 'user_outdated', createdAt = time::now() - 400d,
         termsOfUse = termsOfUseAgreement:0, termsOfUseAgreedAt = time::now() - 399d;
       CREATE user:current SET clerkUserId = 'user_current', createdAt = time::now() - 400d;
       CREATE user:gone SET status = 'deleted', createdAt = time::now() - 400d;
       CREATE user:dev_newcomer SET clerkUserId = 'user_dev_newcomer', createdAt = time::now() - 400d;`,
    );
    // One of dev's test accounts (dev-seed's newcomer): marked as dev-seed's, which the database
    // allows on dev only.
    await run(
      migrator,
      `UPSERT _setting:current SET environment = 'dev';
       CREATE submitterLimits:dev_newcomer SET user = user:dev_newcomer, devSeed = true;
       UPSERT _setting:current SET environment = NONE;`,
    );
    // A newer version of the terms: user:outdated agreed only to an older one.
    await publishVersion(t, 'termsOfUseAgreement', 'Terms one');
    const current = await t.person('user_current');
    await run(
      current,
      `UPDATE $auth SET termsOfUse = fn::legal::latest('termsOfUseAgreement'),
         termsOfUseAgreedAt = time::now()`,
    );
  });
  afterAll(() => t?.close());

  it('shows housekeeping only the accounts that never agreed and are over 30 days old (REQ-CON-051)', async () => {
    expect(await rows(housekeeping, NEVER_AGREED_DUE, { limit: 100 })).toEqual([
      'due',
    ]);
    expect(
      await rows(housekeeping, 'SELECT VALUE record::id(id) FROM user'),
    ).toEqual(['due']);
  });

  it('is refused for an account that agreed to any version, even an out-of-date one (REQ-CON-051)', async () => {
    for (const [id, clerk] of [
      ['outdated', 'user_outdated'],
      ['current', 'user_current'],
      ['ann', 'user_ann'],
    ]) {
      const before = await userRow(id);
      expect(await eraseNeverAgreed(id)).toEqual([undefined, []]);
      // Even the erasure itself, called with the Clerk id directly.
      expect(await eraseDirectly(clerk)).toEqual([undefined, []]);
      expect(
        await notApplied(
          `UPDATE type::record('user', $id) SET status = 'deleted', clerkUserId = NONE,
             termsOfUse = NONE, testimonyConsent = NONE, sharingPrinciples = NONE`,
          { id },
        ),
      ).toEqual([]);
      expect(await userRow(id)).toEqual(before);
      expect(
        await truth(
          `SELECT VALUE id FROM type::record('erasedIdentity', $fp)`,
          { fp: fingerprint(clerk) },
        ),
      ).toEqual([]);
    }
  });

  it('is refused for one of dev’s test accounts, however old (dev-seed’s mark, dev only)', async () => {
    const before = await userRow('dev_newcomer');
    expect(await eraseNeverAgreed('dev_newcomer')).toEqual([undefined, []]);
    expect(await eraseDirectly('user_dev_newcomer')).toEqual([undefined, []]);
    expect(await userRow('dev_newcomer')).toEqual(before);
    // The mark is refused anywhere but dev, so production never has such an account.
    expect(
      await outcome(
        migrator,
        `CREATE submitterLimits:due SET user = user:due, devSeed = true`,
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining('dev only') });
  });

  it('is refused for an account 29 days old (REQ-CON-051)', async () => {
    const before = await userRow('young');
    expect(await eraseNeverAgreed('young')).toEqual([undefined, []]);
    expect(await eraseDirectly('user_young')).toEqual([undefined, []]);
    expect(
      await notApplied(
        `UPDATE user:young SET status = 'deleted', clerkUserId = NONE`,
      ),
    ).toEqual([]);
    expect(await userRow('young')).toEqual(before);
  });

  it('is refused for an account already erased', async () => {
    const before = await userRow('gone');
    expect(await eraseNeverAgreed('gone')).toEqual([undefined, []]);
    expect(
      await notApplied(
        `UPDATE user:gone SET status = 'active', clerkUserId = 'user_back'`,
      ),
    ).toEqual([]);
    expect(await notApplied(`UPDATE user:gone SET status = 'deleted'`)).toEqual(
      [],
    );
    expect(await userRow('gone')).toEqual(before);
  });

  it('queues no Clerk deletion and writes no tombstone for anyone else, and nothing of another kind', async () => {
    for (const row of [
      { kind: 'clerk_user', ref: 'user_ann' },
      { kind: 'clerk_user', ref: 'user_young' },
      { kind: 'bunny_video', ref: 'some-video' },
      { kind: 'image', ref: 'stories/ann_two/' },
    ]) {
      expect(
        await rows(housekeeping, 'CREATE pendingDeletion CONTENT $row', {
          row,
        }),
      ).toEqual([]);
    }
    expect(
      await rows(housekeeping, `CREATE type::record('erasedIdentity', $fp)`, {
        fp: fingerprint('user_bob'),
      }),
    ).toEqual([]);
    expect(await truth('SELECT * FROM pendingDeletion')).toEqual([]);
    expect(await truth('SELECT * FROM erasedIdentity')).toEqual([]);
  });

  it('opens no story or heart to housekeeping (REQ-ACS-002)', async () => {
    expect(await rows(housekeeping, 'SELECT * FROM favourite')).toEqual([]);
    expect(await rows(housekeeping, 'DELETE favourite RETURN BEFORE')).toEqual(
      [],
    );
    expect(await rows(housekeeping, 'DELETE story RETURN BEFORE')).toEqual([]);
    expect(
      await rows(housekeeping, `UPDATE story SET title = 'Changed'`),
    ).toEqual([]);
    expect(await truth('SELECT VALUE id FROM favourite')).toHaveLength(1);
    expect(
      await truth('SELECT VALUE record::id(id) FROM story ORDER BY id'),
    ).toEqual([
      'ann_draft',
      'ann_pending',
      'ann_two',
      'bob_draft',
      'bob_live',
      'bob_pending',
    ]);
    expect(
      await truth(`SELECT VALUE title FROM story WHERE title = 'Changed'`),
    ).toEqual([]);
  });

  it('lets housekeeping change nothing on a due account but erase it', async () => {
    const before = await userRow('due');
    for (const sql of [
      `UPDATE user:due SET clerkUserId = 'user_other'`,
      `UPDATE user:due SET termsOfUse = termsOfUseAgreement:0, termsOfUseAgreedAt = time::now()`,
      `UPDATE user:due SET clerkUserId = NONE`,
    ]) {
      expect(await notApplied(sql)).toEqual([]);
    }
    expect(await userRow('due')).toEqual(before);
  });

  it('erases a due account: the stub, the tombstone and its Clerk account queued (REQ-CON-051)', async () => {
    const [user, pending] = (await eraseNeverAgreed('due')) as [
      string,
      string[],
    ];
    expect(user).toBe('user:due');
    expect(pending).toHaveLength(1);
    expect(await userRow('due')).toEqual([{ status: 'deleted' }]);
    expect(
      await truth('SELECT VALUE record::id(id) FROM erasedIdentity'),
    ).toEqual([fingerprint('user_due')]);
    expect(await truth('SELECT kind, ref FROM pendingDeletion')).toEqual([
      { kind: 'clerk_user', ref: 'user_due' },
    ]);
    // It is no longer due, and its Clerk id can't come back.
    expect(await rows(housekeeping, NEVER_AGREED_DUE, { limit: 100 })).toEqual(
      [],
    );
    expect(
      await outcome(
        await t.service('api_user'),
        `CREATE user SET clerkUserId = 'user_due'`,
      ),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('identity_erased'),
    });
  });
});
