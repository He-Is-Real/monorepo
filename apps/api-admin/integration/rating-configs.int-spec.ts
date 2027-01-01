import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  createPeople,
  run,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { API_OPTIONS } from '@heisreal/http';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { configure } from '../src/app/configure';

const CONFIGS = '/v1/admin/rating-configs';
const AS = {
  admin: ['user_boss', 'Admin'],
  moderator: ['user_mod', 'Moderator'],
} as const;

/** The AI check page's first question, through api-admin's real AppModule: which version is in use. */
describe('the AI check’s configuration routes (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: INestApplication;
  let workflow: Surreal;
  let url: string;

  const call = async (
    who: keyof typeof AS,
    method: 'GET' | 'POST',
    path: string,
    body?: object,
  ) => {
    const [sub, role] = AS[who];
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${clerk.token(sub, { role })}`,
        'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
    expect(await contract.check(method, res)).toEqual([]);
    return { status: res.status, body: await res.json() };
  };

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    await createPeople(t, { mod: 'user_mod', boss: 'user_boss' });
    workflow = await t.service('workflow');
    await run(
      await t.migrator(),
      `CREATE ratingTestStory:one CONTENT {
         title: 'Story one', body: 'Xyzzy', primaryFormat: 'written',
         expected: { min: 0, max: 24 }, expectedNote: 'Note', heldBack: false };`,
    );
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
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('there is none before the first save, then the version saved; only an Admin is told of drafts (REQ-AIC-001, REQ-AIC-004)', async () => {
    for (const who of ['admin', 'moderator'] as const)
      expect(await call(who, 'GET', `${CONFIGS}/current`)).toMatchObject({
        status: 404,
        body: { code: 'no_configuration' },
      });
    const words = {
      systemPrompt: 'Wibble',
      areas: [{ title: 'Area one', guidance: 'Frobnicate' }],
      principlesVersion: 0,
    };
    const save = (version: number | null, systemPrompt = 'Wibble') =>
      call('admin', 'POST', CONFIGS, { ...words, systemPrompt, version });
    expect((await save(1)).status).toBe(201);
    expect((await save(1)).body.code).toBe('configuration_changed');
    const draft = await save(null, 'Plugh');
    expect(draft.status).toBe(201);
    const rate = (configId: string) =>
      run(
        workflow,
        `CREATE storyRating CONTENT {
           story: ratingTestStory:one, config: type::record('ratingConfig', $configId),
           main: 50, areaScores: { 'area-one': 50 }, tookMs: 900 }`,
        { configId },
      );

    const mine = await call('admin', 'GET', `${CONFIGS}/current`);
    expect(mine.body).toMatchObject({
      version: 1,
      systemPrompt: 'Wibble',
      lastCheckedStoryId: null,
      // No rating was made with the draft.
      latestDraft: null,
    });
    await rate(draft.body.id);
    expect(
      (await call('admin', 'GET', `${CONFIGS}/current`)).body.latestDraft,
    ).toMatchObject({
      id: draft.body.id,
      version: null,
      systemPrompt: 'Plugh',
    });
    const theirs = await call('moderator', 'GET', `${CONFIGS}/current`);
    expect(theirs.body.version).toBe(1);
    expect(theirs.body).not.toHaveProperty('latestDraft');
    expect(JSON.stringify(theirs.body)).not.toContain('Plugh');
    expect(
      (await call('moderator', 'GET', `${CONFIGS}/${draft.body.id}`)).status,
    ).toBe(404);
  });
});
