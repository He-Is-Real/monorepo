import { API_OPTIONS } from '@heisreal/http';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  createPeople,
  rows,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { clashOn, CLASH_500 } from './database-clash';

/**
 * The four legal texts (plan 4e), the sharing principles and the Get ready texts through api-admin's real AppModule on its own login and a
 * real SurrealDB, as /admin/consent calls them: read the latest with every version, and save the
 * next version with its audit row. Every answer is checked against api-admin.yaml.
 */
describe('legal texts (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let migrator: Surreal;
  let app: NestExpressApplication;
  let url: string;

  const as = (clerkUserId: string, role = 'Admin') => ({
    authorization: `Bearer ${clerk.token(clerkUserId, { role })}`,
  });
  const PATH = '/v1/admin/legal-documents/testimony-consent/versions';

  async function list(who = as('user_admin'), path = PATH) {
    const res = await fetch(`${url}${path}`, { headers: who });
    expect(await contract.check('GET', res)).toEqual([]);
    return res;
  }
  async function save(body: unknown, who = as('user_admin'), path = PATH) {
    const res = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { ...who, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(await contract.check('POST', res)).toEqual([]);
    return res;
  }
  const versions = () =>
    rows(
      migrator,
      `SELECT VALUE record::id(id) FROM testimonyConsent ORDER BY id`,
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    migrator = await t.migrator();
    await createPeople(t, {
      admin: 'user_admin',
      superadmin: 'user_superadmin',
      moderator: 'user_moderator',
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_admin'))
      .overrideProvider(CLERK_CONFIG)
      .useValue(
        parseClerkConfig({
          issuer: clerk.issuer,
          publicKeyPem: clerk.publicKeyPem,
          authorizedParties: clerk.authorizedParty,
        }),
      )
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      ...API_OPTIONS,
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('an admin reads the latest text and saves the next version, in force at once, with its audit row (REQ-CON-030, REQ-CON-045)', async () => {
    const first = await list();
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    const before = await first.json();
    expect(before).toMatchObject({
      document: 'testimony-consent',
      latest: { version: 0, content: expect.any(String) },
      data: [{ version: 0 }],
    });

    const saved = await save({
      version: 1,
      content: '## Testimony consent\r\n\r\nVersion 1.',
    });
    expect(saved.status).toBe(201);
    expect(saved.headers.get('location')).toBe(PATH);
    const { version, releaseDate } = await saved.json();
    expect(version).toBe(1);

    const after = await (await list()).json();
    expect(after.latest).toEqual({
      version: 1,
      releaseDate,
      // Line ends are stored as \n.
      content: '## Testimony consent\n\nVersion 1.',
    });
    expect(after.data.map((v: { version: number }) => v.version)).toEqual([
      1, 0,
    ]);
    // The version names the admin who published it (no audit row).
    const publishedBy = () =>
      rows(
        migrator,
        'SELECT VALUE record::id(publishedBy) FROM testimonyConsent WHERE record::id(id) > 0 ORDER BY id',
      );
    expect(await publishedBy()).toEqual(['admin']);

    // Any other Admin may too.
    const next = await save(
      { version: 2, content: 'Version 2.' },
      as('user_superadmin', 'Admin'),
    );
    expect(next.status).toBe(201);
    expect(await versions()).toEqual([0, 1, 2]);
    expect(await publishedBy()).toEqual(['admin', 'superadmin']);
  });

  it('refuses a number that isn’t the next one (another admin saved meanwhile) with 409, writing nothing (REQ-SAV-001, REQ-ADM-041, REQ-CON-045)', async () => {
    for (const version of [2, 1, 4]) {
      const res = await save({ version, content: 'A stale edit.' });
      expect(res.status, String(version)).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'document_changed' });
    }
    expect(await versions()).toEqual([0, 1, 2]);
  });

  it('two admins saving the same number at once: one is saved, the other gets 409 (REQ-SAV-001, REQ-ADM-041)', async () => {
    const path = '/v1/admin/legal-documents/privacy-notice/versions';
    const answers = await Promise.all([
      save({ version: 1, content: 'One.' }, as('user_admin'), path),
      save({ version: 1, content: 'Two.' }, as('user_superadmin'), path),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    const refused = answers.find((r) => r.status === 409);
    expect(await refused?.json()).toMatchObject({ code: 'document_changed' });
  });

  it('a database clash is tried again, and one that outlasts its three tries is a 500 with its cause, never "another version was saved"', async () => {
    const path = '/v1/admin/legal-documents/terms-of-use/versions';
    const part = 'the legal text version was not written';
    const before = await (await list(undefined, path)).json();
    const next = {
      version: before.latest.version + 1,
      content: 'The next version.',
    };
    const lasting = clashOn(app.get(SURREAL), part);
    try {
      const res = await save(next, undefined, path);
      expect([res.status, await res.json()]).toEqual([500, CLASH_500]);
      expect(lasting.met()).toBe(3);
    } finally {
      lasting.stop();
    }
    expect(await (await list(undefined, path)).json()).toEqual(before);

    const passing = clashOn(app.get(SURREAL), part, 2);
    try {
      expect((await save(next, undefined, path)).status).toBe(201);
      expect(passing.met()).toBe(2);
    } finally {
      passing.stop();
    }
  });

  it.each([
    ['sharing-principles', 'sharingPrinciples', '## 1. Biblical Integrity'],
    ['preparation-guidelines', 'preparationGuidelines', '## Lighting'],
    ['guiding-questions', 'guidingQuestions', '1. What were your thoughts'],
  ])(
    '%s: listed and saved as the legal texts are (REQ-CON-062, REQ-ADM-046, REQ-CON-030)',
    async (document, table, words) => {
      const path = `/v1/admin/legal-documents/${document}/versions`;
      const before = await list(undefined, path);
      expect(before.status).toBe(200);
      expect(await before.json()).toMatchObject({
        document,
        latest: {
          version: 0,
          content: expect.stringContaining(words),
        },
        data: [{ version: 0 }],
      });

      const skipped = await save({ version: 2, content: 'x' }, undefined, path);
      expect(skipped.status).toBe(409);
      const saved = await save(
        { version: 1, content: 'Version 1.' },
        undefined,
        path,
      );
      expect(saved.status).toBe(201);
      const taken = await save({ version: 1, content: 'x' }, undefined, path);
      expect(taken.status).toBe(409);
      expect(await taken.json()).toMatchObject({ code: 'document_changed' });

      expect(await (await list(undefined, path)).json()).toMatchObject({
        latest: { version: 1, content: 'Version 1.' },
        data: [{ version: 1 }, { version: 0 }],
      });
      expect(
        await rows(
          migrator,
          `SELECT VALUE record::id(publishedBy) FROM ${table}:1`,
        ),
      ).toEqual(['admin']);

      const mod = as('user_moderator', 'Moderator');
      expect((await list(mod, path)).status).toBe(403);
      const refused = await save({ version: 2, content: 'x' }, mod, path);
      expect(refused.status).toBe(403);
    },
  );

  it('is for Admins only, never Moderators (REQ-CON-045)', async () => {
    const mod = as('user_moderator', 'Moderator');
    expect((await list(mod)).status).toBe(403);
    const res = await save({ version: 3, content: 'Not mine to save.' }, mod);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'role_required' });
    expect(await versions()).toEqual([0, 1, 2]);
  });

  it('answers 400 for a body that isn’t a version and its text, and 404 for an unknown text', async () => {
    for (const body of [
      {},
      { version: 3 },
      { version: 3, content: '   ' },
      { version: -1, content: 'x' },
      { version: 3, content: 'x', basedOn: 2 },
    ]) {
      expect((await save(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await list(undefined, '/v1/admin/legal-documents/privacy/versions'))
        .status,
    ).toBe(404);
    expect(await versions()).toEqual([0, 1, 2]);
  });
});
