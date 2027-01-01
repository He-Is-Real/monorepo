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
import { type AiCheckMode, RATING_QUEUE } from '@heisreal/rating-queue';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { AppModule } from '../src/app/app.module';
import { configure } from '../src/app/configure';

const SWITCH = '/v1/admin/ai-check';
const resultsOf = (id: string) => `/v1/admin/rating-configs/${id}/test-results`;
const SAVED = '01JGGZSAVED000000000000000';
const DRAFT = '01JGGZDRAFT000000000000000';

/**
 * AICB-1's two reads through api-admin's real AppModule, each answer checked against
 * api-admin.yaml: what the switch lets through, and the test results under their configuration.
 */
describe('the AI check’s switch and test results (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  /** The queue as the environment's switch makes it; nothing here may publish. */
  const queue: { mode: AiCheckMode; publish: () => Promise<void> } = {
    mode: 'off',
    publish: () => Promise.reject(new Error('nothing is asked for here')),
  };
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: INestApplication;
  let url: string;

  const ask = async (
    path: string,
    who?: 'Moderator' | 'Admin' | 'User',
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(`${url}${path}`, {
      headers: {
        ...headers,
        ...(who
          ? {
              authorization: `Bearer ${clerk.token(`user_${who.toLowerCase()}`, { role: who })}`,
            }
          : {}),
      },
    });
    expect(await contract.check('GET', res)).toEqual([]);
    return res;
  };

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    await createPeople(t, {
      mod: 'user_moderator',
      boss: 'user_admin',
      ann: 'user_user',
    });
    await run(
      await t.migrator(),
      `FOR $c IN $configs {
         CREATE type::record('ratingConfig', $c.id) CONTENT object::extend({
           systemPrompt: 'Wibble ' + $c.id, model: 'jev-1.16.0', principles: sharingPrinciples:0,
           areas: [{ key: 'area-one', title: 'Area one', guidance: 'Frobnicate' }],
           savedBy: user:boss }, $c.set) };
       CREATE ratingTestStory:good1 CONTENT { title: 'Story', body: 'Xyzzy',
         primaryFormat: 'written', expected: { min: 75, max: 100 }, expectedNote: 'Note',
         heldBack: false };
       CREATE ratingTestStory:kept1 CONTENT { title: 'Kept', body: 'Plugh',
         primaryFormat: 'written', expected: { min: 0, max: 30 }, expectedNote: 'Note',
         heldBack: true };`,
      {
        configs: [
          { id: SAVED, set: { version: 1 } },
          { id: DRAFT, set: {} },
        ],
      },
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
      .overrideProvider(RATING_QUEUE)
      .useValue(queue)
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

  it.each([
    ['off', false, false],
    ['test-stories', false, true],
    ['all', true, true],
  ] as const)(
    'while the switch is on "%s", a Moderator and an Admin are told what is sent, and nothing else (REQ-AIC-021)',
    async (mode, ratesSubmittedStories, ratesTestStories) => {
      queue.mode = mode;
      for (const who of ['Moderator', 'Admin'] as const) {
        const res = await ask(SWITCH, who);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          ratesSubmittedStories,
          ratesTestStories,
        });
      }
    },
  );

  it('the switch is read again only once it has changed (REQ-AIC-021)', async () => {
    queue.mode = 'off';
    const first = await ask(SWITCH, 'Moderator');
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    const etag = first.headers.get('etag') ?? '';
    expect(etag).toMatch(/^W\/"/);
    const again = () => ask(SWITCH, 'Moderator', { 'if-none-match': etag });
    const unchanged = await again();
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get('etag')).toBe(etag);
    expect(unchanged.headers.get('cache-control')).toBe('private, no-store');
    queue.mode = 'all';
    expect((await again()).status).toBe(200);
  });

  it('nobody who isn’t staff is told whether the check is on (REQ-AIC-021)', async () => {
    expect((await ask(SWITCH)).status).toBe(401);
    expect((await ask(SWITCH, 'User')).status).toBe(403);
  });

  it('a saved version’s test results open for Moderators, a draft’s for Admins only (REQ-AIC-007)', async () => {
    const status = async (...args: Parameters<typeof ask>) =>
      (await ask(...args)).status;
    expect(await status(resultsOf(SAVED), 'Moderator')).toBe(200);
    expect(await status(resultsOf(DRAFT), 'Admin')).toBe(200);
    expect(await status(resultsOf(DRAFT), 'Moderator')).toBe(404);
    expect(await status(resultsOf('nope'), 'Admin')).toBe(404);
    expect(await status(resultsOf(SAVED), 'User')).toBe(403);
  });

  it('the results list the working stories only, and the old address is gone (REQ-AIC-008)', async () => {
    const res = await ask(resultsOf(SAVED), 'Admin');
    const body = (await res.json()) as { data: { id: string }[] };
    expect(body.data.map((s) => s.id)).toEqual(['good1']);
    expect(JSON.stringify(body)).not.toMatch(/kept1|Kept|Plugh/);
    const old = await fetch(
      `${url}/v1/admin/rating-test-stories?config=${SAVED}`,
      {
        headers: {
          authorization: `Bearer ${clerk.token('user_admin', { role: 'Admin' })}`,
        },
      },
    );
    expect(old.status).toBe(404);
  });
});
