import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  rows,
  run,
  type TestDatabase,
} from '@heisreal/database/integration-testing';
import type { Surreal } from 'surrealdb';
import { DATASET } from '../src/app/dataset';
import { buildVars, fakeUploads } from '../src/app/plan';
import type { PrivateFiles } from '../src/app/private/files';
import { RefusedError } from '../src/app/config';
import { resetEverything } from '../src/app/reset-dev';
import { reset } from '../src/app/seed';
import { saveNewestConfig } from '../src/private/newest-config';
import { devDatabase } from '../testing';
import { nonsense, NONSENSE_WORDS } from '../testing/nonsense';

/**
 * The AI check's private files in the reset and in save-config, on a real SurrealDB with the real schema,
 * as `dev_seed` (seed.int-spec.ts). Nonsense stands in for the files.
 */
const vars = () => buildVars(DATASET, fakeUploads(), nonsense());

describe('the AI check’s private files (REQ-DEVS-007)', () => {
  let t: TestDatabase;
  let seeder: Surreal;

  beforeAll(async () => {
    ({ t, seeder } = await devDatabase({ environment: 'dev' }));
    await reset(seeder, vars());
  });
  afterAll(() => t.close());

  const TABLES = ['ratingConfig', 'ratingTestStory', 'storyRating'];
  /** Everything in the three tables but the moment of the reset. */
  const held = async () => {
    const migrator = await t.migrator();
    return Promise.all(
      TABLES.map((table) =>
        rows<Record<string, unknown>>(
          migrator,
          `SELECT * OMIT at FROM ${table} ORDER BY id`,
        ),
      ),
    );
  };

  it('are loaded beside the dummy stories, the same rows after every reset, and everything else in their tables goes', async () => {
    await reset(seeder, vars());
    const [configs, stories, ratings] = await held();
    const { principles, ...config } = nonsense().aiConfig;
    expect(configs).toEqual([
      {
        ...config,
        id: expect.any(String),
        version: 1,
        principles: `sharingPrinciples:${principles}`,
        savedBy: `user:${DATASET.moderator}`,
      },
    ]);
    const theme = (key: string) =>
      `theme:⟨${DATASET.themes.find((x) => x.key === key)?.id}⟩`;
    expect(stories).toEqual(
      nonsense().testStories.map(({ id, themes, ...fields }) => ({
        ...fields,
        id: `ratingTestStory:${id}`,
        themeRefs: themes.map(theme),
        version: 1,
      })),
    );
    expect(ratings).toEqual([]);

    // A day of use on dev: a saved version, a tested draft, ratings, and a test story of an older file.
    const migrator = await t.migrator();
    await run(
      migrator,
      `LET $c = (SELECT * OMIT id, at FROM ONLY ratingConfig LIMIT 1);
         CREATE ratingConfig:later CONTENT object::extend($c, { version: 2 });
         CREATE ratingConfig:draft CONTENT object::extend($c, { version: NONE });
         UPDATE ratingTestStory:ts001 SET title = 'Edited';
         CREATE ratingTestStory:ts900 CONTENT { title: 'Old', body: 'Old', primaryFormat: 'written',
           expected: { min: 1, max: 2 }, expectedNote: 'Old', heldBack: false };
         FOR $s IN [story:seed_w01, ratingTestStory:ts001] {
           CREATE storyRating CONTENT { story: $s, config: ratingConfig:draft, main: 5, tookMs: 1 };
         };`,
    );
    expect((await held()).map((r) => r.length)).toEqual([3, 4, 2]);
    await reset(seeder, vars());
    expect(await held()).toEqual([configs, stories, ratings]);
  });

  it('change nothing when the database refuses one, and its error holds none of their words', async () => {
    const before = await held();
    const refused = async (change: (seed: ReturnType<typeof vars>) => void) => {
      const seed = vars();
      change(seed);
      const message = await reset(seeder, seed).then(
        () => 'no error',
        (err: Error) => err.message,
      );
      expect(message).not.toBe('no error');
      expect(message).not.toMatch(NONSENSE_WORDS);
      expect(await held()).toEqual(before);
      return message;
    };
    await refused((s) => (s.testStories[0].row['title'] = 'Zxq '.repeat(40)));
    await refused(
      (s) => (s.testStories[0].row['expected'] = { min: 97, max: 61 }),
    );
    await refused(
      (s) => (s.testStories[1].row['transcript'] = [{ text: 'Quux' }]),
    );
    await refused((s) => (s.aiConfig.row['areas'] = [{ key: 'Plover' }]));
    expect(await refused((s) => (s.aiConfig.principles = 7))).toContain(
      'ai-config.json: principles',
    );
  });

  it('are refused before Clerk or Bunny is touched when only the database can tell one is wrong', async () => {
    const before = await held();
    const touched: string[] = [];
    vi.stubGlobal('fetch', async (url: unknown) => {
      touched.push(String(url));
      throw new Error('no network');
    });
    try {
      const resetWith = (change: (files: PrivateFiles) => void) => {
        const files = nonsense();
        change(files);
        return resetEverything(
          seeder,
          { name: 'zone', host: 'bunny.example', region: 'de', password: 'x' },
          DATASET.stories,
          fakeUploads(),
          (staff) => buildVars(DATASET, fakeUploads(), files, { staff }),
          async () => {
            touched.push('Clerk');
            return [];
          },
        ).then(
          () => undefined,
          (err: unknown) => err as Error,
        );
      };
      const version = await resetWith((f) => (f.aiConfig.principles = 7));
      expect(version).toBeInstanceOf(RefusedError);
      expect(version?.message).toContain('ai-config.json: principles');
      const title = await resetWith(
        (f) => (f.testStories[0].title = 'Zxq '.repeat(40)),
      );
      expect(title).toBeInstanceOf(RefusedError);
      expect(title?.message).not.toMatch(NONSENSE_WORDS);
      expect(touched).toEqual([]);

      // Good files get past the rehearsal, to Clerk and then Bunny.
      const unreachable = await resetWith(() => undefined);
      expect(unreachable).not.toBeInstanceOf(RefusedError);
      expect(touched[0]).toBe('Clerk');
      expect(touched[1]).toContain('bunny.example');
      expect(await held()).toEqual(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('get dev’s newest saved configuration back from save-config, never a draft, and the next reset loads it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dev-seed-config-'));
    try {
      await reset(seeder, vars());
      const save = () => saveNewestConfig(seeder, dir);
      const saved = () =>
        JSON.parse(readFileSync(join(dir, 'ai-config.json'), 'utf8'));
      expect(await save()).toBe(1);
      expect(saved()).toEqual(nonsense().aiConfig);

      const migrator = await t.migrator();
      await run(
        migrator,
        `LET $c = (SELECT * OMIT id, at FROM ONLY ratingConfig LIMIT 1);
           CREATE ratingConfig:ten CONTENT object::extend($c, { version: 10, systemPrompt: 'Ten' });
           CREATE ratingConfig:nine CONTENT object::extend($c, { version: 9, systemPrompt: 'Nine' });
           CREATE ratingConfig:draft CONTENT object::extend($c, { version: NONE, systemPrompt: 'Draft' });`,
      );
      expect(await save()).toBe(10);
      expect(saved()).toEqual({
        ...nonsense().aiConfig,
        systemPrompt: 'Ten',
      });

      await reset(
        seeder,
        buildVars(DATASET, fakeUploads(), {
          ...nonsense(),
          aiConfig: saved(),
        }),
      );
      expect(
        await rows(migrator, 'SELECT version, systemPrompt FROM ratingConfig'),
      ).toEqual([{ version: 1, systemPrompt: 'Ten' }]);

      await run(migrator, 'DELETE ratingConfig WHERE version != NONE');
      await expect(save()).rejects.toThrow('no saved configuration');
    } finally {
      rmSync(dir, { recursive: true });
      await reset(seeder, vars());
    }
  });
});
