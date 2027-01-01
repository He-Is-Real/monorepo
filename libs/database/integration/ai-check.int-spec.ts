import type { Surreal } from 'surrealdb';
import {
  agreeAll,
  createPeople,
  outcome,
  rows,
  run,
  TestDatabase,
  trustSubmitters,
} from './support/harness';
import {
  draft,
  ERASE,
  RATE,
  seedRatingConfig,
  step,
  submit,
} from './support/world';

/**
 * The AI check's three tables (schema-07): who may read and write them, which values they hold, and
 * that a story's ratings go with it. Made-up words only: the real ones are private.
 */
const TABLES = ['ratingConfig', 'storyRating', 'ratingTestStory'];
const TEST_STORY = {
  title: 'Test story one',
  body: 'Plugh',
  primaryFormat: 'written',
  expected: { min: 10, max: 30 },
  expectedNote: 'Expected because plover',
  heldBack: false,
};
const CREATE_TEST_STORY =
  'CREATE type::record("ratingTestStory", $id) CONTENT $row RETURN NONE';

describe('the AI check’s tables', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let admin: Surreal;
  let workflow: Surreal;
  let apiUser: Surreal;
  let housekeeping: Surreal;
  let publicRead: Surreal;
  let ann: Surreal;

  const person = async (p: string) => {
    await createPeople(t, { [p]: `user_${p}` });
    await trustSubmitters(t, p);
    const s = await t.person(`user_${p}`);
    await agreeAll(s);
    return s;
  };
  const ratings = (story: string) =>
    rows(
      migrator,
      `SELECT VALUE main FROM storyRating WHERE story = type::record($story)`,
      { story },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    admin = await t.service('api_admin');
    workflow = await t.service('workflow');
    apiUser = await t.service('api_user');
    housekeeping = await t.service('housekeeping');
    publicRead = await t.service('api_public_read');
    await createPeople(t, { moderator: 'user_mod' });
    await seedRatingConfig(migrator);
    await run(migrator, CREATE_TEST_STORY, { id: 'kept', row: TEST_STORY });
    ann = await person('ann');
    await draft(ann, 'ann_s');
    await submit(ann, 'ann_s');
    await step(admin, 'ann_s', 'approved');
    await run(workflow, RATE, { story: 'ann_s' });
  });
  afterAll(() => t?.close());

  describe('reading', () => {
    it.each(TABLES)(
      '%s: nobody but api-admin and workflow reads it, not even the story’s owner or a count',
      async (table) => {
        expect(await rows(migrator, `SELECT * FROM ${table}`)).toHaveLength(1);
        for (const db of [publicRead, apiUser, housekeeping, ann]) {
          expect(await rows(db, `SELECT * FROM ${table}`)).toEqual([]);
          expect(
            (
              await rows<{ count: number }>(
                db,
                `SELECT count() FROM ${table} GROUP ALL`,
              )
            )[0]?.count ?? 0,
          ).toBe(0);
        }
      },
    );

    it('api-admin reads all three; workflow the configurations and test stories, not the ratings', async () => {
      const readable = async (db: Surreal) => {
        const seen: string[] = [];
        for (const table of TABLES)
          if ((await rows(db, `SELECT * FROM ${table}`)).length > 0)
            seen.push(table);
        return seen;
      };
      expect(await readable(admin)).toEqual(TABLES);
      expect(await readable(workflow)).toEqual([
        'ratingConfig',
        'ratingTestStory',
      ]);
    });
  });

  describe('writing', () => {
    const CONFIG = `{ systemPrompt: 'Zxq', areas: [], model: 'model-1',
      principles: sharingPrinciples:0, savedBy: user:moderator }`;

    it('a configuration: api-admin adds one, with a version or as a draft without; nobody else does', async () => {
      await run(
        admin,
        `CREATE ratingConfig:draft CONTENT ${CONFIG};
         CREATE ratingConfig:two CONTENT object::extend(${CONFIG}, { version: 2 })`,
      );
      for (const db of [workflow, apiUser, housekeeping, publicRead, ann])
        expect(
          await rows(db, `CREATE ratingConfig:refused CONTENT ${CONFIG}`),
        ).toEqual([]);
      expect(
        await rows(
          migrator,
          'SELECT id, version FROM ratingConfig ORDER BY id',
        ),
      ).toEqual([
        { id: 'ratingConfig:draft' },
        { id: 'ratingConfig:one', version: 1 },
        { id: 'ratingConfig:two', version: 2 },
      ]);
      await run(migrator, 'DELETE ratingConfig:draft, ratingConfig:two');
    });

    it('a configuration’s version number is used once, and any number of drafts have none', async () => {
      const save = (id: string, version?: number) =>
        outcome(
          admin,
          `CREATE type::record('ratingConfig', $id) CONTENT object::extend(${CONFIG}, $version) RETURN NONE`,
          { id, version: version === undefined ? {} : { version } },
        );
      expect(await save('repeat', 1)).toEqual({
        ok: false,
        error: expect.stringContaining('ratingConfig_version'),
      });
      for (const id of ['draft_a', 'draft_b'])
        expect(await save(id)).toMatchObject({ ok: true });
      expect(
        await rows(migrator, 'SELECT VALUE id FROM ratingConfig ORDER BY id'),
      ).toEqual([
        'ratingConfig:draft_a',
        'ratingConfig:draft_b',
        'ratingConfig:one',
      ]);
      await run(migrator, 'DELETE ratingConfig:draft_a, ratingConfig:draft_b');
    });

    it('a rating: only workflow adds one', async () => {
      for (const db of [admin, apiUser, housekeeping, publicRead, ann])
        expect(await rows(db, RATE, { story: 'ann_s' })).toEqual([]);
      expect(await ratings('story:ann_s')).toEqual([40]);
    });

    it('a test story: no service adds one', async () => {
      for (const db of [
        admin,
        workflow,
        apiUser,
        housekeeping,
        publicRead,
        ann,
      ])
        await run(db, CREATE_TEST_STORY, { id: 'refused', row: TEST_STORY });
      expect(
        await rows(migrator, 'SELECT VALUE id FROM ratingTestStory'),
      ).toEqual(['ratingTestStory:kept']);
    });

    it.each(TABLES)(
      '%s: no service changes or deletes a row',
      async (table) => {
        const before = await rows(migrator, `SELECT * FROM ${table}`);
        const change = {
          ratingConfig: `systemPrompt = 'Quux'`,
          storyRating: 'main = 99',
          ratingTestStory: `title = 'Quux'`,
        }[table];
        // api-admin may update a test story, so there the database answers why not (below).
        const saves = (db: Surreal) =>
          db === admin && table === 'ratingTestStory';
        for (const db of [
          admin,
          workflow,
          apiUser,
          housekeeping,
          publicRead,
          ann,
        ]) {
          if (!saves(db)) await run(db, `UPDATE ${table} SET ${change}`);
          await run(db, `DELETE ${table}`);
        }
        expect(await rows(migrator, `SELECT * FROM ${table}`)).toEqual(before);
      },
    );
  });

  describe('saving what we expect of a test story', () => {
    const KEPT = 'SELECT * FROM ONLY ratingTestStory:kept';
    const kept = async () =>
      (await rows<Record<string, unknown>>(migrator, KEPT))[0];
    const save = (db: Surreal, set: string) =>
      outcome(db, `UPDATE ratingTestStory:kept SET ${set} RETURN NONE`);

    beforeEach(async () => {
      await run(
        migrator,
        'DELETE storyRating WHERE story = ratingTestStory:kept',
      );
      await run(migrator, 'DELETE ratingTestStory:kept');
      await run(migrator, CREATE_TEST_STORY, { id: 'kept', row: TEST_STORY });
    });

    it('a new one is version 1, and nobody has changed it', async () => {
      expect(await kept()).toEqual({
        ...TEST_STORY,
        id: 'ratingTestStory:kept',
        themeRefs: [],
        version: 1,
      });
    });

    it('api-admin changes the range, the note or both: one version up, who and when (REQ-AIC-060)', async () => {
      const from = Date.now();
      const by = 'changedBy = user:moderator';
      for (const [i, set] of [
        'expected = { min: 20, max: 40 }',
        `expectedNote = 'Xyzzy'`,
        `expected.max = 50, expectedNote = 'Quux'`,
      ].entries()) {
        expect(await save(admin, `${set}, ${by}`)).toMatchObject({ ok: true });
        expect((await kept())?.['version']).toBe(i + 2);
      }
      const { changedAt, ...rest } = (await kept()) ?? {};
      expect(rest).toEqual({
        ...TEST_STORY,
        id: 'ratingTestStory:kept',
        themeRefs: [],
        expected: { min: 20, max: 50 },
        expectedNote: 'Quux',
        version: 4,
        changedBy: 'user:moderator',
      });
      // The container's clock may differ a little from this machine's.
      expect(Math.abs(Date.parse(String(changedAt)) - from)).toBeLessThan(
        60_000,
      );
    });

    it('the version and the time are the database’s, whatever is sent', async () => {
      await save(
        admin,
        `version = 40, changedAt = d'2001-01-01T00:00:00Z', changedBy = user:moderator`,
      );
      const row = await kept();
      expect(row?.['version']).toBe(2);
      expect(Date.parse(String(row?.['changedAt']))).toBeGreaterThan(
        Date.parse('2020-01-01'),
      );
    });

    it.each([
      `title = 'Quux'`,
      `body = 'Quux'`,
      'body = NONE',
      `primaryFormat = 'audio'`,
      'themeRefs = [theme:one]',
      `transcript = [{ startMs: 0, text: 'Quux' }]`,
      'heldBack = true',
    ])(
      'the database refuses api-admin any other field: %s, alone or beside a range (REQ-AIC-060)',
      async (change) => {
        const before = await kept();
        for (const set of [
          change,
          `${change}, expected = { min: 20, max: 40 }, changedBy = user:moderator`,
        ])
          expect(await save(admin, set)).toEqual({
            ok: false,
            error: expect.stringContaining('range and note'),
          });
        expect(await kept()).toEqual(before);
      },
    );

    it.each([
      ['a save that names nobody', ''],
      ['one that empties the name', ', changedBy = NONE'],
      ['one that names a person who is not there', ', changedBy = user:nobody'],
    ])(
      '%s is refused, on a row already changed once too (REQ-AIC-060)',
      async (_, by) => {
        const refused = {
          ok: false,
          error: expect.stringContaining('changedBy'),
        };
        const change = `expectedNote = 'Quux'${by}`;
        for (const changes of [0, 1]) {
          if (changes)
            expect(
              await save(
                admin,
                `expectedNote = 'X', changedBy = user:moderator`,
              ),
            ).toMatchObject({ ok: true });
          const before = await kept();
          expect(await save(admin, change)).toEqual(refused);
          expect(await kept()).toEqual(before);
        }
      },
    );

    it('each way to write a save names an existing person, the same one again included (REQ-AIC-060)', async () => {
      const write = (how: string) =>
        outcome(admin, `UPDATE ratingTestStory:kept ${how} RETURN NONE`);
      const WAYS: [string, (by: string) => string][] = [
        [
          'SET',
          (by) => `SET expectedNote = 'Quux'${by && `, changedBy = ${by}`}`,
        ],
        [
          'MERGE',
          (by) => `MERGE { expectedNote: 'Quux'${by && `, changedBy: ${by}`} }`,
        ],
        [
          'PATCH',
          (by) =>
            `PATCH [{ op: 'replace', path: '/expectedNote', value: 'Quux' }${
              by && `, { op: 'replace', path: '/changedBy', value: ${by} }`
            }]`,
        ],
      ];
      await save(admin, `expectedNote = 'X', changedBy = user:moderator`);
      for (const [name, how] of WAYS) {
        const before = await kept();
        for (const by of ['', 'user:nobody'])
          expect(await write(how(by)), `${name} ${by}`).toMatchObject({
            ok: false,
          });
        expect(await kept()).toEqual(before);
      }
      for (const [name, how] of WAYS.slice(0, 2))
        expect(await write(how('user:moderator')), name).toMatchObject({
          ok: true,
        });
      expect(await kept()).toMatchObject({
        version: 4,
        changedBy: 'user:moderator',
      });
    });

    it('every other service’s save changes nothing', async () => {
      const before = await kept();
      for (const db of [workflow, apiUser, housekeeping, publicRead, ann])
        await save(db, `expectedNote = 'Quux', changedBy = user:moderator`);
      expect(await kept()).toEqual(before);
    });
  });

  describe('values', () => {
    it.each([
      ['below 0', { min: -1, max: 30 }],
      ['above 100', { min: 10, max: 101 }],
      ['upside down', { min: 31, max: 30 }],
      ['not whole', { min: 10.5, max: 30 }],
      ['text', { min: '10', max: 30 }],
      ['missing its top', { min: 10 }],
      ['holding something else', { min: 10, max: 30, mid: 20 }],
    ])(
      'a test story’s range %s is refused, when made and when edited',
      async (_, expected) => {
        expect(
          await outcome(migrator, CREATE_TEST_STORY, {
            id: 'bad',
            row: { ...TEST_STORY, expected },
          }),
        ).toMatchObject({ ok: false });
        expect(
          await outcome(
            migrator,
            'UPDATE ratingTestStory:kept SET expected = $expected',
            { expected },
          ),
        ).toMatchObject({ ok: false });
        expect(
          await rows(migrator, 'SELECT id, expected FROM ratingTestStory'),
        ).toEqual([
          { id: 'ratingTestStory:kept', expected: TEST_STORY.expected },
        ]);
      },
    );

    it.each([
      'expected.min = 31',
      'expected.max = 9',
      'expected.max = 101',
      'expected.min = -1',
    ])('editing one end alone is checked too: %s is refused', async (edit) => {
      expect(
        await outcome(migrator, `UPDATE ratingTestStory:kept SET ${edit}`),
      ).toMatchObject({ ok: false });
      expect(
        await rows(migrator, 'SELECT VALUE expected FROM ratingTestStory:kept'),
      ).toEqual([TEST_STORY.expected]);
    });

    it('a range may be one number, and go from 0 to 100', async () => {
      for (const expected of [
        { min: 50, max: 50 },
        { min: 0, max: 100 },
        TEST_STORY.expected,
      ])
        expect(
          await outcome(
            migrator,
            'UPDATE ratingTestStory:kept SET expected = $expected',
            { expected },
          ),
        ).toMatchObject({ ok: true });
    });

    it('a test story without its note is refused', async () => {
      for (const expectedNote of [undefined, '', '  '])
        expect(
          await outcome(migrator, CREATE_TEST_STORY, {
            id: 'bad',
            row: { ...TEST_STORY, expectedNote },
          }),
        ).toMatchObject({ ok: false });
    });

    it('a rating holds whole scores from 0 to 100, or an error and no scores', async () => {
      const rate = (fields: string) =>
        outcome(
          workflow,
          `CREATE storyRating CONTENT { story: ratingTestStory:kept, config: ratingConfig:one,
             tookMs: 5, ${fields} }`,
        );
      for (const bad of [
        'main: 101',
        'main: -1',
        'main: 4.5',
        'main: 5, areaScores: { one: 101 }',
        `main: 5, areaScores: { one: 'high' }`,
      ])
        expect(await rate(bad), bad).toMatchObject({ ok: false });
      expect(
        await rate('main: 0, areaScores: { one: 0, two: 100 }'),
      ).toMatchObject({ ok: true });
      expect(await rate(`error: 'timeout'`)).toMatchObject({ ok: true });
      expect(
        await rows(
          admin,
          `SELECT main, areaScores, error FROM storyRating
             WHERE story = ratingTestStory:kept ORDER BY main`,
        ),
      ).toEqual([
        { error: 'timeout' },
        { main: 0, areaScores: { one: 0, two: 100 } },
      ]);
    });
  });

  describe('a story’s ratings go with it, and nobody else’s', () => {
    afterEach(async () => {
      expect(await ratings('story:ann_s')).toEqual([40]);
    });

    it('when its owner or an Admin deletes it (REQ-DAT-031)', async () => {
      const bob = await person('bob');
      for (const [who, id] of [
        [bob, 'bob_a'],
        [admin, 'bob_b'],
      ] as const) {
        await draft(bob, id);
        await run(workflow, RATE, { story: id });
        expect(await ratings(`story:${id}`)).toEqual([40]);
        await run(who, `DELETE type::record('story', $id)`, { id });
        expect(await ratings(`story:${id}`)).toEqual([]);
      }
    });

    it('when its owner’s account is erased (REQ-DAT-044)', async () => {
      const cat = await person('cat');
      await draft(cat, 'cat_s');
      await run(workflow, RATE, { story: 'cat_s' });
      await run(apiUser, ERASE, {
        clerkUserId: 'user_cat',
        reason: 'account_deleted',
      });
      expect(await ratings('story:cat_s')).toEqual([]);
    });

    it('when the nightly housekeeping deletes it', async () => {
      await createPeople(t, { dan: 'user_dan' });
      await run(
        migrator,
        `CREATE story:dan_old CONTENT { submitter: user:dan, slug: 'dan-old', title: 'Old draft',
           body: 'Plugh', primaryFormat: 'written', updatedAt: time::now() - 400d }`,
      );
      await run(workflow, RATE, { story: 'dan_old' });
      await run(housekeeping, 'DELETE story:dan_old');
      expect(await rows(migrator, 'SELECT id FROM story:dan_old')).toEqual([]);
      expect(await ratings('story:dan_old')).toEqual([]);
    });

    it('so a rating that arrives after the delete is refused', async () => {
      expect(await outcome(workflow, RATE, { story: 'gone' })).toEqual({
        ok: false,
        error: expect.stringContaining('a rating needs an existing story'),
      });
    });

    it('and so is one of a test story that a reset has removed', async () => {
      const rate = `CREATE storyRating CONTENT {
        story: ratingTestStory:old, config: ratingConfig:one, main: 40, tookMs: 5 }`;
      await run(migrator, CREATE_TEST_STORY, { id: 'old', row: TEST_STORY });
      expect(await outcome(workflow, rate)).toMatchObject({ ok: true });
      await run(
        migrator,
        'DELETE storyRating WHERE story = ratingTestStory:old',
      );
      await run(migrator, 'DELETE ratingTestStory:old');
      expect(await outcome(workflow, rate)).toEqual({
        ok: false,
        error: expect.stringContaining('a rating needs an existing story'),
      });
      expect(await ratings('ratingTestStory:old')).toEqual([]);
    });
  });
});
