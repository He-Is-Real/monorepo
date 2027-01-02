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
import { STAFF_CLERK } from '../src/app/staff/staff-clerk';

const SWITCH = '/v1/admin/ai-check';
const resultsOf = (id: string) => `/v1/admin/rating-configs/${id}/test-results`;
const DATASET = '/v1/admin/rating-test-stories';
const SAVED = '01JGGZSAVED000000000000000';
const DRAFT = '01JGGZDRAFT000000000000000';

/**
 * AICB-1's two reads through api-admin's real AppModule, each answer checked against
 * api-admin.yaml: what the switch lets through, and the test results under their configuration. And
 * the AI Test Dataset's four routes (AITD-4, AITD-7).
 */
describe('the AI check’s switch, test results and test dataset (api-admin)', () => {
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
       CREATE ratingTestStory:spoken CONTENT { title: 'Spoken', primaryFormat: 'audio',
         transcript: [{ startMs: 0, text: 'Plugh' }, { startMs: 900, text: 'Plover' }],
         expected: { min: 0, max: 24 }, expectedNote: 'Other note', heldBack: true };`,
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
      .overrideProvider(STAFF_CLERK)
      .useValue({
        emails: async (ids: string[]) =>
          new Map(ids.map((id) => [id, `${id}@heisreal.today`])),
      })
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

  it('the results list the working stories only (REQ-AIC-008)', async () => {
    const res = await ask(resultsOf(SAVED), 'Admin');
    const body = (await res.json()) as { data: { id: string }[] };
    expect(body.data.map((s) => s.id)).toEqual(['good1']);
    expect(JSON.stringify(body)).not.toMatch(/spoken|Plugh/i);
  });

  describe('the AI Test Dataset', () => {
    const GOOD = `${DATASET}/good1`;
    const good1 = {
      id: 'good1',
      title: 'Story',
      primaryFormat: 'written',
      expected: { min: 75, max: 100 },
      expectedNote: 'Note',
      heldBack: false,
      version: 1,
      changedByEmail: null,
      changedAt: null,
    };
    const spoken = {
      ...good1,
      id: 'spoken',
      title: 'Spoken',
      primaryFormat: 'audio',
      expected: { min: 0, max: 24 },
      expectedNote: 'Other note',
      heldBack: true,
    };
    const read = async (path: string) =>
      (await (await ask(path, 'Moderator')).json()) as Record<string, unknown>;
    const save = async (
      body: unknown,
      ifMatch: string | null,
      who: 'Moderator' | 'Admin' | 'User' = 'Moderator',
      path = GOOD,
      type: string | null = 'application/merge-patch+json',
    ) => {
      const res = await fetch(`${url}${path}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${clerk.token(`user_${who.toLowerCase()}`, { role: who })}`,
          ...(type === null ? {} : { 'content-type': type }),
          ...(ifMatch === null ? {} : { 'if-match': ifMatch }),
        },
        body:
          typeof body === 'string' || body instanceof Buffer
            ? body
            : JSON.stringify(body),
      });
      expect(await contract.check('PATCH', res)).toEqual([]);
      return { status: res.status, body: await res.json() };
    };

    beforeEach(async () => {
      await run(
        await t.migrator(),
        `FOR $was IN [
           { id: ratingTestStory:good1, expected: { min: 75, max: 100 }, expectedNote: 'Note' },
           { id: ratingTestStory:spoken, expected: { min: 0, max: 24 }, expectedNote: 'Other note' }
         ] {
           LET $s = (SELECT * OMIT version, changedBy, changedAt FROM ONLY $was.id);
           DELETE $was.id;
           CREATE $was.id CONTENT object::extend($s, $was);
         };`,
      );
    });

    it('staff read every test story, those kept back marked, and the words one at a time; nobody else does (REQ-AIC-075)', async () => {
      for (const who of ['Moderator', 'Admin'] as const) {
        const res = await ask(DATASET, who);
        expect(await res.json()).toEqual({ data: [good1, spoken] });
      }
      const one = await ask(GOOD, 'Moderator');
      expect(one.headers.get('etag')).toBe('"1"');
      expect(await one.json()).toEqual({
        ...good1,
        body: 'Xyzzy',
        transcript: null,
      });
      expect(await read(`${DATASET}/spoken`)).toEqual({
        ...spoken,
        body: null,
        transcript: [
          { startMs: 0, text: 'Plugh' },
          { startMs: 900, text: 'Plover' },
        ],
      });
      expect(
        (await ask(GOOD, 'Moderator', { 'if-none-match': '"1"' })).status,
      ).toBe(304);
      expect((await ask(`${DATASET}/nope`, 'Moderator')).status).toBe(404);
      for (const path of [DATASET, GOOD])
        expect((await ask(path, 'User')).status).toBe(403);
      expect((await save({ expectedNote: 'X' }, '"1"', 'User')).status).toBe(
        403,
      );
    });

    describe('a test story’s ratings', () => {
      const RATINGS = `${GOOD}/ratings`;
      beforeAll(async () => {
        // One at a time: a rating is timed when it is stored.
        for (const [id, story, config, set] of [
          [
            'first',
            'good1',
            SAVED,
            { main: 41, areaScores: { 'area-one': 41 } },
          ],
          ['failed', 'good1', SAVED, { error: 'unavailable' }],
          ['draft', 'good1', DRAFT, { main: 13 }],
          ['newest', 'good1', SAVED, { main: 88 }],
          ['kept', 'spoken', SAVED, { main: 17 }],
        ] as const)
          await run(
            await t.migrator(),
            `CREATE type::record('storyRating', $id) CONTENT object::extend({
               story: type::record('ratingTestStory', $story),
               config: type::record('ratingConfig', $config), tookMs: 1 }, $set);`,
            { id, story, config, set },
          );
      });

      it('a Moderator and an Admin read those made with a saved version, newest first, without area scores; a draft’s that was never saved is left out (REQ-AIC-106)', async () => {
        const rating = {
          at: expect.stringMatching(/Z$/),
          configVersion: 1,
          main: null,
          error: null,
        };
        for (const who of ['Moderator', 'Admin'] as const) {
          const res = await ask(RATINGS, who);
          expect(res.status).toBe(200);
          expect(res.headers.get('cache-control')).toBe('private, no-store');
          expect(await res.json()).toEqual({
            data: [
              { ...rating, id: 'newest', main: 88 },
              { ...rating, id: 'failed', error: 'unavailable' },
              { ...rating, id: 'first', main: 41 },
            ],
          });
          const etag = res.headers.get('etag') ?? '';
          expect(etag).toMatch(/^W\/"/);
          expect(
            (await ask(RATINGS, who, { 'if-none-match': etag })).status,
          ).toBe(304);
        }
      });

      it('a draft’s ratings are its version’s once it is saved unchanged, as in the test results (REQ-AIC-007, REQ-AIC-106)', async () => {
        // The words of the draft, saved as version 2, and again as version 3.
        for (const version of [2, 3])
          await run(
            await t.migrator(),
            `LET $d = (SELECT * OMIT id, at FROM ONLY type::record('ratingConfig', $draft));
             CREATE type::record('ratingConfig', $id)
               CONTENT object::extend($d, { version: $version });`,
            { draft: DRAFT, id: `saved${version}`, version },
          );
        const { data } = (await read(RATINGS)) as {
          data: { id: string; configVersion: number }[];
        };
        expect(data.map((r) => [r.id, r.configVersion])).toEqual([
          ['newest', 1],
          ['draft', 2],
          ['failed', 1],
          ['first', 1],
        ]);
      });

      it('nothing about those of a story kept back for the final check is answered, to an Admin either (REQ-AIC-008, REQ-AIC-106)', async () => {
        for (const who of ['Moderator', 'Admin'] as const) {
          const res = await ask(`${DATASET}/spoken/ratings`, who);
          expect(res.status).toBe(403);
          const text = await res.text();
          expect(JSON.parse(text)).toMatchObject({
            code: 'test_story_held_back',
          });
          expect(text).not.toMatch(/17|kept|configVersion/);
        }
      });

      it('an unknown story has none, and nobody else reads any (REQ-AIC-106)', async () => {
        const unknown = await ask(`${DATASET}/nope/ratings`, 'Moderator');
        expect(unknown.status).toBe(404);
        expect((await ask(RATINGS, 'User')).status).toBe(403);
        expect((await ask(RATINGS)).status).toBe(401);
      });
    });

    it('a Moderator and an Admin change the range, one end of it, or the note; the story says who and when (REQ-AIC-072)', async () => {
      expect(await save({ expected: { min: 40, max: 60 } }, '"1"')).toEqual({
        status: 200,
        body: { id: 'good1', version: 2 },
      });
      expect(
        (await save({ expected: { max: 55 } }, '"2"', 'Admin')).status,
      ).toBe(200);
      expect(
        (await save({ expectedNote: '  New note ' }, '"3"', 'Admin')).body,
      ).toEqual({ id: 'good1', version: 4 });
      const { data } = (await read(DATASET)) as { data: unknown[] };
      expect(data).toEqual([
        {
          ...good1,
          expected: { min: 40, max: 55 },
          expectedNote: 'New note',
          version: 4,
          changedByEmail: 'user_admin@heisreal.today',
          changedAt: expect.stringMatching(/Z$/),
        },
        spoken,
      ]);
    });

    it('one kept back for the final check is changed like the rest (REQ-AIC-075)', async () => {
      const path = `${DATASET}/spoken`;
      const before = await read(path);
      const version = Number(before['version']);
      const change = {
        expected: { min: 5, max: 35 },
        expectedNote: 'Changed note',
      };
      expect(await save(change, `"${version}"`, 'Moderator', path)).toEqual({
        status: 200,
        body: { id: 'spoken', version: version + 1 },
      });
      expect(await read(path)).toEqual({
        ...before,
        ...change,
        version: version + 1,
        changedByEmail: 'user_moderator@heisreal.today',
        changedAt: expect.stringMatching(/Z$/),
      });
    });

    it.each([
      ['a form', 'application/x-www-form-urlencoded', 'expectedNote=Quux'],
      ['plain JSON', 'application/json', '{"expectedNote":"Quux"}'],
      ['text', 'text/plain', '{"expectedNote":"Quux"}'],
      ['nothing said', undefined, Buffer.from('{"expectedNote":"Quux"}')],
    ])(
      'a save sent as %s is refused, changing nothing (REQ-AIC-072)',
      async (_, type, body) => {
        const answer = await save(body, '"1"', 'Moderator', GOOD, type ?? null);
        expect(answer).toMatchObject({
          status: 400,
          body: {
            code: 'validation_failed',
            errors: [{ pointer: '', code: 'content_type' }],
          },
        });
        expect(await read(GOOD)).toMatchObject({
          version: 1,
          expectedNote: 'Note',
        });
      },
    );

    it('the type may be in capitals and name its characters', async () => {
      const type = 'Application/Merge-Patch+JSON; charset=utf-8';
      const body = { expectedNote: 'Quux' };
      expect((await save(body, '"1"', 'Admin', GOOD, type)).status).toBe(200);
    });

    it.each([
      [{ expected: { min: 61, max: 60 } }, '/expected', 'min_over_max'],
      [{ expected: { max: 74 } }, '/expected', 'min_over_max'],
      [{ expected: { min: -1 } }, '/expected/min', 'out_of_range'],
      [{ expected: { max: 101 } }, '/expected/max', 'out_of_range'],
      [{ expected: { min: 1.5 } }, '/expected/min', 'out_of_range'],
      [{ expected: { min: null } }, '/expected/min', 'out_of_range'],
      [{ expected: null }, '/expected', 'invalid_body'],
      [{ expected: {} }, '/expected', 'required'],
      [{ expected: { min: 1, mid: 2 } }, '/expected', 'unknown_field'],
      [{ expectedNote: null }, '/expectedNote', 'required'],
      [{ expectedNote: ' \u0085 ' }, '/expectedNote', 'required'],
      [{ expectedNote: 'x'.repeat(501) }, '/expectedNote', 'too_long'],
      [{ expectedNote: 'X', title: 'Quux' }, '', 'unknown_field'],
      [{ heldBack: true }, '', 'unknown_field'],
      [{}, '', 'required'],
    ])(
      'refuses %j, changing nothing (REQ-AIC-072)',
      async (body, pointer, code) => {
        const answer = await save(body, '"1"');
        expect(answer.status).toBe(400);
        expect(answer.body).toMatchObject({
          code: 'validation_failed',
          errors: [{ pointer, code }],
        });
        expect((await read(GOOD))['version']).toBe(1);
      },
    );

    it('a note may hold 500 characters, each emoji one', async () => {
      const expectedNote = '🙂'.repeat(500);
      expect((await save({ expectedNote }, '"1"')).status).toBe(200);
      expect((await read(GOOD))['expectedNote']).toBe(expectedNote);
    });

    it('of two people saving at once one is saved and the other refused; a save without a version is refused too (REQ-AIC-073)', async () => {
      const answers = await Promise.all([
        save({ expectedNote: 'One' }, '"1"'),
        save({ expectedNote: 'Two' }, '"1"', 'Admin'),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 412]);
      expect(await save({ expectedNote: 'Three' }, '"1"')).toMatchObject({
        status: 412,
        body: { code: 'stale_version' },
      });
      expect((await save({ expectedNote: 'Three' }, null)).status).toBe(428);
      expect((await read(GOOD))['version']).toBe(2);
      expect(
        (await save({ expectedNote: 'X' }, '"1"', 'Admin', `${DATASET}/nope`))
          .status,
      ).toBe(404);
    });
  });
});
