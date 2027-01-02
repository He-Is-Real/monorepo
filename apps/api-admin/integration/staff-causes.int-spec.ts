import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import {
  DatabaseQueryError,
  DatabaseUnavailableError,
  SURREAL,
} from '@heisreal/database';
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

const PATH = '/v1/moderation/stories';
const GENERIC = {
  type: 'about:blank',
  title: 'Internal server error',
  status: 500,
};

/**
 * MDF2: api-admin tells signed-in staff why a request failed, and nobody else, through its real
 * AppModule. The database is real; the one failing call is made to fail.
 */
describe('why a request failed, to staff only (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: INestApplication;
  let db: Surreal;
  let url: string;

  const token = (sub: string, role: string) => clerk.token(sub, { role });
  const ask = async (bearer?: string, path = PATH) => {
    const res = await fetch(`${url}${path}`, {
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    });
    expect(await contract.check('GET', res)).toEqual([]);
    return { status: res.status, body: await res.json() };
  };
  /** Runs `work` while every query whose SurrealQL contains `part` fails with `error`. */
  const failing = async <T>(
    part: string,
    error: Error,
    work: () => Promise<T>,
  ): Promise<T> => {
    const real = db.query.bind(db) as (...args: unknown[]) => unknown;
    const value = (...args: unknown[]) => {
      if (String(args[0]).includes(part)) throw error;
      return real(...args);
    };
    Object.defineProperty(db, 'query', { value, configurable: true });
    try {
      return await work();
    } finally {
      delete (db as Partial<Surreal>).query;
    }
  };

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    await createPeople(t, {
      mod: 'user_mod',
      boss: 'user_boss',
      ann: 'user_ann',
      late: 'user_late',
    });
    db = await t.service('api_admin');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(db)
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

  it('an error nobody foresaw says its name and message to a Moderator and an Admin alike, and to nobody else (REQ-ERR-051)', async () => {
    const boom = new RangeError('the list went wrong');
    await failing('FROM story', boom, async () => {
      for (const [sub, role] of [
        ['user_mod', 'Moderator'],
        ['user_boss', 'Admin'],
      ]) {
        expect(await ask(token(sub, role)), role).toEqual({
          status: 500,
          body: { ...GENERIC, cause: 'RangeError: the list went wrong' },
        });
      }
      expect(await ask(token('user_ann', 'User'))).toEqual({
        status: 403,
        body: {
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          code: 'role_required',
          detail: 'This needs the Moderator role or higher',
          requiredRole: 'Moderator',
        },
      });
      for (const refused of [undefined, 'not-a-token']) {
        expect(await ask(refused), String(refused)).toEqual({
          status: 401,
          body: { type: 'about:blank', title: 'Unauthorized', status: 401 },
        });
      }
    });
  });

  it('a failure before the role is checked has no cause, a moderator’s included (REQ-ERR-051)', async () => {
    const boom = new Error('the lookup went wrong');
    await failing('FROM user', boom, async () => {
      expect(await ask(token('user_late', 'Moderator'))).toEqual({
        status: 500,
        body: GENERIC,
      });
    });
  });

  it('something thrown that has no words gives the plain answer (REQ-ERR-051)', async () => {
    const wordless = Object.create(null) as Error;
    const answer = await failing('FROM story', wordless, () =>
      ask(token('user_mod', 'Moderator')),
    );
    expect(answer).toEqual({ status: 500, body: GENERIC });
  });

  it('the database restarting says what the database answered, beside when to try again (REQ-ERR-051)', async () => {
    const away = new DatabaseUnavailableError('socket closed');
    const answer = await failing('FROM story', away, () =>
      ask(token('user_mod', 'Moderator')),
    );
    expect(answer).toEqual({
      status: 503,
      body: expect.objectContaining({
        code: 'service_restarting',
        retryAfterSeconds: expect.any(Number),
        cause: 'DatabaseUnavailableError: socket closed',
      }),
    });
  });

  describe('the AI check’s configuration in the log', () => {
    const CONFIGS = '/v1/admin/rating-configs';
    const words = {
      systemPrompt: 'Wibble prompt',
      areas: [{ title: 'Wibble area', guidance: 'Wibble guidance' }],
    };
    /** Sends `body` as an Admin; answers what came back and every line logged until the request's own. */
    const logged = async (
      path: string,
      body: object,
      method = 'POST',
      headers: Record<string, string> = {},
    ) => {
      const lines: string[] = [];
      const keep = (line: unknown) => void lines.push(String(line));
      const spies = (['log', 'warn', 'error'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(keep),
      );
      try {
        const res = await fetch(`${url}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token('user_boss', 'Admin')}`,
            'content-type': 'application/json',
            ...headers,
          },
          ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
        });
        const answer = await res.text();
        await vi.waitFor(() =>
          expect(lines.join('\n')).toContain(`"message":"${method} `),
        );
        return { status: res.status, answer, log: lines.join('\n') };
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }
    };

    it.each([CONFIGS, `${CONFIGS}/abc/checks`, `${CONFIGS}/abc/test-run`])(
      'a refused request to %s leaves none of its words (AIM-8)',
      async (path) => {
        const { status, log } = await logged(path, {
          ...words,
          version: 1,
          principlesVersion: -1,
        });
        expect(status).toBe(400);
        expect(log).not.toMatch(/wibble/i);
      },
    );

    it('a saved version is named by its id alone', async () => {
      const { status, log } = await logged(CONFIGS, {
        ...words,
        version: 1,
        principlesVersion: 0,
      });
      expect(status).toBe(201);
      expect(log).toMatch(/"rating":\{"config_id":"[^"]+"\}/);
      expect(log).not.toMatch(/wibble/i);
    });

    it('a test story’s range and note are in no line, whether the save is refused or accepted (AITD-4)', async () => {
      await run(
        await t.migrator(),
        `CREATE ratingTestStory:one CONTENT { title: 'Wibble title', body: 'Wibble words',
           primaryFormat: 'written', expected: { min: 10, max: 20 },
           expectedNote: 'Wibble before', heldBack: false }`,
      );
      const save = (min: number, ifMatch: Record<string, string>) =>
        logged(
          '/v1/admin/rating-test-stories/one',
          { expected: { min, max: 87 }, expectedNote: 'Wibble note' },
          'PATCH',
          { 'content-type': 'application/merge-patch+json', ...ifMatch },
        );
      const current = { 'if-match': '"1"' };
      const answers = [
        await save(-43, current),
        await save(93, current),
        await save(43, { 'if-match': '"7"' }),
        await save(43, {}),
        await save(43, current),
      ];
      expect(answers.map((a) => a.status)).toEqual([400, 400, 412, 428, 200]);
      for (const { log } of answers) {
        expect(log).toContain('/v1/admin/rating-test-stories/:id');
        expect(log).not.toMatch(
          /wibble|request\W+body|"(min|max|expected|expectedNote)\\?":/i,
        );
      }
    });

    const STORIES = '/v1/admin/rating-test-stories';
    const CONTENT = { 'content-type': 'application/merge-patch+json' };
    it.each([
      ['GET', CONFIGS, 'ratingConfig', {}, {}],
      ['GET', `${CONFIGS}/abc/test-results`, 'ratingConfig', {}, {}],
      [
        'POST',
        CONFIGS,
        'ratingConfig',
        { ...words, version: 1, principlesVersion: 0 },
        {},
      ],
      ['GET', STORIES, 'ratingTestStory', {}, {}],
      ['GET', `${STORIES}/one`, 'FROM $story', {}, {}],
      ['GET', `${STORIES}/one/ratings`, 'FROM storyRating', {}, {}],
      [
        'PATCH',
        `${STORIES}/one`,
        'BEGIN TRANSACTION',
        { expectedNote: 'Wibble note' },
        { ...CONTENT, 'if-match': '"1"' },
      ],
    ])(
      'a database error that quotes private words leaves them in no line and no answer: %s %s (AIM-8, AITD-4, REQ-ERR-051)',
      async (method, path, query, body, headers) => {
        const quoting = Object.assign(
          new DatabaseQueryError(
            "Found 'Wibble note\n    at Wibble words' for field `expectedNote`",
            0,
          ),
          { code: 'refused_value', cause: new Error('Wibble cause') },
        );
        const { status, answer, log } = await failing(query, quoting, () =>
          logged(path, body, method, headers),
        );
        expect(status).toBe(500);
        expect(JSON.parse(answer)).toEqual({
          ...GENERIC,
          cause: 'DatabaseQueryError (refused_value)',
        });
        expect(log).toContain('DatabaseQueryError (refused_value)');
        expect(log).toMatch(/\\n {4}at .+staff-causes\.int-spec/);
        expect(log).not.toMatch(/wibble/i);
      },
    );

    it('on every other route the log and the answer keep the words (REQ-ERR-051)', async () => {
      const { answer, log } = await failing(
        'FROM story',
        new RangeError('the list went wrong'),
        () => logged(PATH, {}, 'GET'),
      );
      expect(JSON.parse(answer)).toMatchObject({
        cause: 'RangeError: the list went wrong',
      });
      expect(log).toContain('RangeError: the list went wrong');
    });
  });

  it('a cause never holds the caller’s own token (REQ-ERR-052)', async () => {
    const mine = token('user_mod', 'Moderator');
    const quoting = new Error(`refused <${mine}> and ${btoa(mine)}`);
    const { body } = await failing('FROM story', quoting, () => ask(mine));
    expect(body).toEqual({
      ...GENERIC,
      cause: 'Error: refused <[removed]> and [removed]',
    });
  });

  it('a sign-in the database refuses after the role was checked is told nothing more (REQ-ERR-002, REQ-ERR-051)', async () => {
    const boss = token('user_boss', 'Admin');
    const { body } = await ask(boss, '/v1/admin/submission-settings');
    const { version, settings } = body;
    const real = db.newSession.bind(db);
    let refused = 0;
    const value = async () => {
      const session = await real();
      session.authenticate = async () => {
        refused++;
        throw new Error('why the database refused it');
      };
      return session;
    };
    Object.defineProperty(db, 'newSession', { value, configurable: true });
    try {
      const res = await fetch(`${url}/v1/admin/submission-settings`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${boss}`,
          'content-type': 'application/json',
          'if-match': `"${version}"`,
        },
        body: JSON.stringify(settings),
      });
      expect(await contract.check('PUT', res)).toEqual([]);
      expect([res.status, await res.json()]).toEqual([
        401,
        { type: 'about:blank', title: 'Unauthorized', status: 401 },
      ]);
      expect(refused).toBe(1);
    } finally {
      delete (db as Partial<Surreal>).newSession;
    }
  });

  it('a refusal of what someone sent has no cause (REQ-ERR-016)', async () => {
    const { status, body } = await ask(
      token('user_mod', 'Moderator'),
      `${PATH}?limit=0`,
    );
    expect([status, body.code]).toEqual([400, 'validation_failed']);
    expect(body).not.toHaveProperty('cause');
  });
});
