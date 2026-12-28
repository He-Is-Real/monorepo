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

/** Starts with a digit, as some people's random ids do: as text, those are written in ⟨⟩. */
const ADMIN_ID = '7admin';

/**
 * The submission limits through api-admin's real AppModule on its own
 * login and a real SurrealDB, as /admin/limits calls them: read them with their version,
 * save the whole set at that version (If-Match), and the audit row the database writes. Every
 * answer is checked against api-admin.yaml.
 */
describe('submission settings (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let migrator: Surreal;
  let app: NestExpressApplication;
  let url: string;

  const DEFAULTS = {
    storyTextMin: 200,
    storyTextMax: 10_000,
    themesMin: 1,
    themesMax: 5,
    openDraftsMax: 3,
    submissionsPer7Days: 1,
    uploadRequestsPerHour: 10,
    uploadsPer7Days: 5,
    videoMaxBytes: 4_294_967_296,
    audioMaxBytes: 524_288_000,
    mediaMaxSeconds: 900,
    // Joel, 2026-11-20: the largest picture file, 3 MiB.
    imageMaxBytes: 3_145_728,
    // The deletion times, read as their defaults before any admin saved them.
    rejectedRetentionDays: 90,
    editingRetentionDays: 186,
  };
  const as = (clerkUserId: string, role = 'Admin') => ({
    authorization: `Bearer ${clerk.token(clerkUserId, { role })}`,
  });
  const admin = () => as('user_admin');

  async function read(who: Record<string, string> = admin()) {
    const res = await fetch(`${url}/v1/admin/submission-settings`, {
      headers: who,
    });
    expect(await contract.check('GET', res)).toEqual([]);
    return res;
  }
  async function save(
    body: unknown,
    ifMatch: string | null,
    who: Record<string, string> = admin(),
  ) {
    const res = await fetch(`${url}/v1/admin/submission-settings`, {
      method: 'PUT',
      headers: {
        ...who,
        'content-type': 'application/json',
        ...(ifMatch === null ? {} : { 'if-match': ifMatch }),
      },
      body: JSON.stringify(body),
    });
    expect(await contract.check('PUT', res)).toEqual([]);
    return res;
  }
  const problem = async (res: Response) =>
    (await res.json()) as { code: string; errors?: { pointer: string }[] };
  const stored = () =>
    rows<Record<string, unknown>>(
      migrator,
      `SELECT * OMIT id, updatedAt, changedBy, changedByRole FROM ONLY submissionSettings:current`,
    ).then(([r]) => r);
  /** No audit log; the row keeps who changed it last, and their role. */
  const changedBy = () =>
    rows(
      migrator,
      'SELECT record::id(changedBy) AS by, changedByRole FROM ONLY submissionSettings:current',
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    migrator = await t.migrator();
    await createPeople(t, {
      [ADMIN_ID]: 'user_admin',
      other_admin: 'user_otheradmin',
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

  it('an admin reads the limits at version 1 and saves new ones at that version; the database audits it (REQ-ADM-020, REQ-DAT-007)', async () => {
    const first = await read();
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe('"1"');
    const body = (await first.json()) as {
      version: number;
      changedBy: string | null;
      settings: typeof DEFAULTS;
      bounds: Record<string, { min: number; max: number }>;
    };
    expect(body).toMatchObject({ version: 1, changedBy: null });
    expect(body.settings).toEqual(DEFAULTS);
    expect(body.bounds['videoMaxBytes']).toEqual({
      min: 1_048_576,
      max: 10_737_418_240,
    });
    expect(body.bounds['imageMaxBytes']).toEqual({
      min: 204_800,
      max: 20_971_520,
    });

    const next = {
      ...DEFAULTS,
      submissionsPer7Days: 2,
      videoMaxBytes: 2048 * 1_048_576,
      mediaMaxSeconds: 20 * 60,
      imageMaxBytes: 1024 * 1024,
      rejectedRetentionDays: 60,
    };
    const saved = await save(next, '"1"');
    expect(saved.status).toBe(200);
    expect(saved.headers.get('etag')).toBe('"2"');
    expect(await saved.json()).toEqual({ id: 'current', version: 2 });
    expect(await stored()).toEqual({ ...next, version: 2 });
    // In force for everyone at once: what the submit flow reads (no grandfathering).
    expect(
      await rows(
        migrator,
        `RETURN fn::settings::submission().submissionsPer7Days`,
      ),
    ).toEqual([2]);
    // The nightly housekeeping's deletion dates move with it (fn::story::deletes_at).
    expect(
      await rows(
        migrator,
        `RETURN fn::settings::submission().rejectedRetentionDays`,
      ),
    ).toEqual([60]);
    // The largest picture file: what RequestUpload and the database check a picture against.
    expect(
      await rows(migrator, `RETURN fn::upload::image_limits().maxBytes`),
    ).toEqual([1024 * 1024]);
    expect(await changedBy()).toEqual([
      { by: ADMIN_ID, changedByRole: 'Admin' },
    ]);
    const again = (await (await read()).json()) as { changedBy: string };
    expect(again.changedBy).toBe(ADMIN_ID);
  });

  it('refuses limits out of bounds or a minimum over its maximum, field by field, writing nothing (REQ-ADM-038, REQ-DAT-007, REQ-SHR-131)', async () => {
    const before = await stored();
    const cases: [Record<string, unknown>, string][] = [
      [
        { ...DEFAULTS, storyTextMin: 5000, storyTextMax: 4000 },
        '/storyTextMin',
      ],
      [{ ...DEFAULTS, storyTextMax: 50_001 }, '/storyTextMax'],
      [{ ...DEFAULTS, openDraftsMax: 0 }, '/openDraftsMax'],
      [{ ...DEFAULTS, uploadsPer7Days: -1 }, '/uploadsPer7Days'],
      [{ ...DEFAULTS, submissionsPer7Days: 1.5 }, '/submissionsPer7Days'],
      [{ ...DEFAULTS, videoMaxBytes: 10_737_418_241 }, '/videoMaxBytes'],
      [{ ...DEFAULTS, mediaMaxSeconds: 59 }, '/mediaMaxSeconds'],
      [{ ...DEFAULTS, audioMaxBytes: '500' }, '/audioMaxBytes'],
      [{ ...DEFAULTS, imageMaxBytes: 204_799 }, '/imageMaxBytes'],
      [{ ...DEFAULTS, imageMaxBytes: 20_971_521 }, '/imageMaxBytes'],
      [{ ...DEFAULTS, rejectedRetentionDays: 6 }, '/rejectedRetentionDays'],
      [{ ...DEFAULTS, editingRetentionDays: 3651 }, '/editingRetentionDays'],
      [{ ...DEFAULTS, featured: true }, '/featured'],
    ];
    for (const [body, pointer] of cases) {
      const res = await save(body, '"2"');
      expect([pointer, res.status]).toEqual([pointer, 400]);
      const p = await problem(res);
      expect(p.code).toBe('validation_failed');
      expect(p.errors?.[0]?.pointer).toBe(pointer);
    }
    expect(await stored()).toEqual(before);
  });

  it('a stale save gets 412 and a save without If-Match 428, writing nothing (REQ-SAV-001)', async () => {
    const before = await stored();
    const stale = await save({ ...DEFAULTS, themesMax: 6 }, '"1"');
    expect(stale.status).toBe(412);
    expect((await problem(stale)).code).toBe('stale_version');
    const bare = await save({ ...DEFAULTS, themesMax: 6 }, null);
    expect(bare.status).toBe(428);
    expect(await stored()).toEqual(before);
  });

  it('two admins saving the same version at once: one is saved, the other gets 412 (REQ-SAV-001)', async () => {
    const [a, b] = await Promise.all([
      save({ ...DEFAULTS, openDraftsMax: 4 }, '"2"'),
      save({ ...DEFAULTS, openDraftsMax: 5 }, '"2"', as('user_otheradmin')),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 412]);
    const [draftsMax, by] =
      a.status === 200 ? [4, ADMIN_ID] : [5, 'other_admin'];
    expect(await stored()).toMatchObject({
      openDraftsMax: draftsMax,
      version: 3,
    });
    expect(await changedBy()).toEqual([{ by, changedByRole: 'Admin' }]);
  });

  it('a database clash is tried again, and one that outlasts its three tries is a 500 with its cause, never "someone else changed the limits"', async () => {
    const before = await stored();
    const lasting = clashOn(app.get(SURREAL), 'settings_cmd:stale_version');
    try {
      const res = await save({ ...DEFAULTS, openDraftsMax: 6 }, '"3"');
      expect([res.status, await res.json()]).toEqual([500, CLASH_500]);
      expect(lasting.met()).toBe(3);
    } finally {
      lasting.stop();
    }
    expect(await stored()).toEqual(before);

    const passing = clashOn(app.get(SURREAL), 'settings_cmd:stale_version', 2);
    try {
      const res = await save({ ...DEFAULTS, openDraftsMax: 6 }, '"3"');
      expect(res.status).toBe(200);
      expect(passing.met()).toBe(2);
    } finally {
      passing.stop();
    }
    expect(await stored()).toMatchObject({ openDraftsMax: 6, version: 4 });
  });

  it('is for Admin and above (D1): a moderator can neither read nor save; no token is 401', async () => {
    const before = await stored();
    const moderator = as('user_moderator', 'Moderator');
    expect((await read(moderator)).status).toBe(403);
    expect((await save(DEFAULTS, '"4"', moderator)).status).toBe(403);
    expect((await read({})).status).toBe(401);
    expect((await save(DEFAULTS, '"4"', {})).status).toBe(401);
    expect(await stored()).toEqual(before);
  });
});
