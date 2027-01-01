import type { HttpException } from '@nestjs/common';
import {
  agreeAll,
  createPeople,
  answered,
  draft,
  processed,
  rows,
  run,
  step,
  submit,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import type { AiCheckMode, RatingJob } from '@heisreal/rating-queue';
import { RecordId, type Surreal } from 'surrealdb';
import { AiChecks } from '../src/app/ai-check/ai-checks';
import {
  aiCheckState,
  type RatingFacts,
} from '../src/app/ai-check/ai-check-state';
import { ChecksStore } from '../src/app/ai-check/checks.store';
import {
  type ConfigInput,
  RatingConfigsStore,
} from '../src/app/ai-check/rating-configs.store';
import { RatingsStore } from '../src/app/ai-check/ratings.store';
import { StoryRatingsStore } from '../src/app/ai-check/story-ratings.store';
import { TestStoriesStore } from '../src/app/ai-check/test-stories.store';
import { decodeCursor, encodeCursor } from '../src/app/moderation/list-query';
import {
  type ListQuery,
  ModerationStore,
} from '../src/app/moderation/moderation.store';

const MINUTE = 60_000;
const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ADMIN = new RecordId('user', 'admin');
const OTHER = new RecordId('user', 'other');

/** Made-up words only: the real ones are private. */
const config = (over: Partial<ConfigInput> = {}): ConfigInput => ({
  systemPrompt: 'Wibble',
  areas: [
    { title: 'Area one', guidance: 'Frobnicate' },
    { title: 'Area two', guidance: 'Plugh' },
  ],
  principlesVersion: 0,
  ...over,
});

/** A rating's id, as the queue makes one: when it was asked for, then its own number. */
function ratingId(at: number, n: number): string {
  let time = '';
  for (let ms = at, i = 0; i < 10; i++, ms = Math.floor(ms / 32)) {
    time = BASE32[ms % 32] + time;
  }
  return time + String(n).padStart(16, '0');
}

/**
 * The AI check's stores on api-admin's own login and a real SurrealDB, with ratings written as the
 * rating job writes them. The pages that use the routes prove the rest.
 */
describe('the AI check (api-admin)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let workflow: Surreal;
  let configs: RatingConfigsStore;
  let ratings: RatingsStore;
  let tests: TestStoriesStore;
  let storyRatings: StoryRatingsStore;
  let moderation: ModerationStore;
  let adminDb: Surreal;
  let ann: Surreal;
  let sent: RatingJob[];
  let checksIn: (mode: AiCheckMode) => AiChecks;

  const save = async (
    version: number | null,
    input = config(),
    user = ADMIN,
  ) => {
    const saved = await configs.save(input, version, user);
    if (typeof saved === 'string' || 'unknownKey' in saved) {
      throw new Error(`refused: ${JSON.stringify(saved)}`);
    }
    return saved;
  };
  const rate = (
    id: string,
    story: string,
    configId: string,
    result: { main: number } | { error: string },
  ) =>
    run(
      workflow,
      `CREATE type::record('storyRating', $id) CONTENT object::extend({
         story: type::record($story), config: type::record('ratingConfig', $configId),
         tookMs: 900 }, $result)`,
      {
        id,
        story,
        configId,
        result:
          'main' in result
            ? {
                ...result,
                areaScores: { 'area-one': result.main, 'area-two': 100 },
              }
            : result,
      },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    workflow = await t.service('workflow');
    const db = await t.service('api_admin');
    adminDb = db;
    storyRatings = new StoryRatingsStore(db);
    moderation = new ModerationStore(db);
    configs = new RatingConfigsStore(db);
    ratings = new RatingsStore(db);
    tests = new TestStoriesStore(db);
    checksIn = (mode) =>
      new AiChecks(new ChecksStore(db), configs, tests, {
        mode,
        publish: async (job) => void sent.push(job),
      });
    await createPeople(t, {
      admin: 'user_admin',
      other: 'user_other',
      moderator: 'user_mod',
      ann: 'user_ann',
    });
    await trustSubmitters(t, 'ann');
    ann = await t.person('user_ann');
    await agreeAll(ann);
    await draft(ann, 'ann_s');
    await submit(ann, 'ann_s');
    await draft(ann, 'ann_draft');
  });
  beforeEach(async () => {
    sent = [];
    await run(
      migrator,
      `DELETE storyRating; DELETE ratingConfig; DELETE ratingTestStory;
       FOR $s IN $stories {
         CREATE type::record('ratingTestStory', $s.id) CONTENT {
           title: 'Story ' + $s.id, body: 'Xyzzy', primaryFormat: 'written',
           expected: { min: $s.min, max: $s.max }, expectedNote: 'Note of ' + $s.id,
           heldBack: $s.heldBack };
       };`,
      {
        stories: [
          { id: 'good1', min: 75, max: 100, heldBack: false },
          { id: 'good2', min: 75, max: 100, heldBack: false },
          { id: 'bad1', min: 0, max: 24, heldBack: false },
          { id: 'bad2', min: 0, max: 24, heldBack: false },
          { id: 'keptgood', min: 75, max: 100, heldBack: true },
          { id: 'keptbad', min: 0, max: 24, heldBack: true },
        ],
      },
    );
  });
  afterAll(() => t?.close());

  describe('configurations', () => {
    it('each save is the next version and leaves the earlier ones as they were (REQ-AIC-001)', async () => {
      const one = await save(1);
      const before = await configs.byId(one.id, false);
      await save(2, config({ systemPrompt: 'Wobble' }));

      expect(await configs.byId(one.id, false)).toEqual(before);
      expect(
        (await configs.versions(undefined, 9)).map((v) => v.version),
      ).toEqual([2, 1]);
      expect(await configs.inUse()).toMatchObject({
        version: 2,
        systemPrompt: 'Wobble',
      });
    });

    it('refuses any number but the next one, writing nothing (REQ-AIC-002)', async () => {
      await save(1);
      for (const version of [1, 3]) {
        expect(await configs.save(config(), version, OTHER)).toBe('changed');
      }
      expect(await rows(migrator, 'SELECT id FROM ratingConfig')).toHaveLength(
        1,
      );
    });

    it('two Admins saving the same number at once: one is saved, the other refused (REQ-AIC-002)', async () => {
      const answers = await Promise.all(
        [ADMIN, OTHER].map((user) => configs.save(config(), 1, user)),
      );
      expect(answers.filter((a) => a === 'changed')).toHaveLength(1);
      expect(await rows(migrator, 'SELECT id FROM ratingConfig')).toHaveLength(
        1,
      );
    });

    it('an area keeps its key when its title changes; an unknown key or Sharing Principles version is refused (REQ-AIC-003)', async () => {
      await save(1);
      const areas = (await configs.inUse())?.areas ?? [];
      const { id } = await save(
        2,
        config({
          areas: [
            { ...areas[0], title: 'Renamed' },
            { title: 'Area one', guidance: 'New' },
          ],
        }),
      );
      const renamed = (await configs.byId(id, false))?.areas ?? [];
      expect(renamed[0]).toMatchObject({ key: areas[0].key, title: 'Renamed' });
      expect(renamed[1].key).not.toBe(areas[0].key);

      expect(
        await configs.save(
          config({ areas: [{ key: 'nope', title: 'A', guidance: '' }] }),
          3,
          ADMIN,
        ),
      ).toEqual({ unknownKey: 0 });
      expect(
        await configs.save(config({ principlesVersion: 99 }), 3, ADMIN),
      ).toBe('unknown_principles');
    });

    it('a draft is never in use or listed, and only an Admin opens it; the same words again are the same draft (REQ-AIC-004)', async () => {
      await save(1);
      const words = config({ systemPrompt: 'Draft' });
      const draftOne = await save(null, words);
      expect(await save(null, words)).toEqual({
        id: draftOne.id,
        created: false,
      });
      expect((await save(null, words, OTHER)).created).toBe(true);

      expect((await configs.inUse())?.version).toBe(1);
      expect(await configs.versions(undefined, 9)).toHaveLength(1);
      expect(await configs.byId(draftOne.id, false)).toBeUndefined();
      expect(await configs.byId(draftOne.id, true)).toMatchObject({
        systemPrompt: 'Draft',
      });
    });

    it('an Admin gets their own newest draft back, tested or not, until a version is saved after it (REQ-AIC-004)', async () => {
      await save(1);
      const mine = await save(null, config({ systemPrompt: 'Mine' }));
      const theirs = await save(
        null,
        config({ systemPrompt: 'Theirs' }),
        OTHER,
      );
      const back = async () =>
        (await configs.newestDraft(ADMIN, (await configs.inUse())?.at ?? ''))
          ?.id;
      expect(await back()).toBe(mine.id);
      const at = Date.now();
      await rate(ratingId(at, 1), 'ratingTestStory:good1', mine.id, {
        main: 90,
      });
      await rate(ratingId(at, 2), 'story:ann_s', theirs.id, { main: 90 });
      const untested = await save(
        null,
        config({ systemPrompt: 'Never rated' }),
      );
      expect(await back()).toBe(untested.id);

      await save(2, config({ systemPrompt: 'Mine' }));
      expect(await back()).toBeUndefined();
    });
  });

  describe('test results', () => {
    it('judges each story against its range and counts the mistakes apart (REQ-AIC-005)', async () => {
      const { id } = await save(1);
      const at = Date.now();
      await rate(ratingId(at, 1), 'ratingTestStory:good1', id, { main: 90 });
      await rate(ratingId(at, 2), 'ratingTestStory:good2', id, { main: 73 });
      await rate(ratingId(at, 3), 'ratingTestStory:bad1', id, { main: 80 });
      const running = await tests.results(id, false);
      expect(running?.run).toMatchObject({
        startedAt: new Date(at).toISOString(),
        total: 4,
        rated: 3,
        failed: 0,
        finished: false,
      });
      expect(running?.summary.couldntBeMade).toBe(0);

      await rate(ratingId(at, 4), 'ratingTestStory:bad2', id, { main: 40 });
      const done = await tests.results(id, false);
      expect(done?.run).toMatchObject({ rated: 4, finished: true });
      expect(
        Object.fromEntries(
          (done?.data ?? []).map((s) => [s.id, [s.outcome, s.close]]),
        ),
      ).toEqual({
        good1: ['asExpected', false],
        good2: ['markedDown', true],
        bad1: ['passedByMistake', false],
        bad2: ['outOfRange', false],
      });
      expect(done?.summary).toEqual({
        asExpected: 1,
        total: 4,
        goodMarkedDown: 1,
        goodTotal: 2,
        badPassed: 1,
        badOutOfRange: 1,
        badTotal: 2,
        couldntBeMade: 0,
      });
    });

    it('a test ends after 10 minutes, and its failed and missing ratings couldn’t be made (REQ-AIC-006)', async () => {
      const { id } = await save(1);
      const at = Date.now() - 11 * MINUTE;
      await rate(ratingId(at, 1), 'ratingTestStory:good1', id, { main: 90 });
      await rate(ratingId(at, 2), 'ratingTestStory:bad1', id, {
        error: 'unavailable',
      });
      const found = await tests.results(id, false);
      expect(found?.run).toMatchObject({ rated: 1, failed: 1, finished: true });
      expect(found?.summary).toMatchObject({ asExpected: 1, couldntBeMade: 3 });
    });

    it('shows the newest test, and a check of one test story is not a test (REQ-AIC-006)', async () => {
      const { id } = await save(1);
      const first = Date.now() - 20 * MINUTE;
      const second = first + MINUTE;
      for (const [at, main] of [
        [first, 90],
        [second, 80],
      ]) {
        await rate(ratingId(at, 1), 'ratingTestStory:good1', id, { main });
        await rate(ratingId(at, 2), 'ratingTestStory:good2', id, { main });
      }
      await rate(ratingId(second + MINUTE, 1), 'ratingTestStory:good1', id, {
        main: 10,
      });
      const found = await tests.results(id, false);
      expect(found?.run?.startedAt).toBe(new Date(second).toISOString());
      expect(found?.data.find((s) => s.id === 'good1')?.rating?.main).toBe(80);
    });

    it('a draft’s results are for Admins, and stay with the version saved from it (REQ-AIC-007)', async () => {
      const { id } = await save(null);
      const at = Date.now();
      await rate(ratingId(at, 1), 'ratingTestStory:good1', id, { main: 90 });
      await rate(ratingId(at, 2), 'ratingTestStory:bad1', id, { main: 10 });
      expect(await tests.results(id, false)).toBeUndefined();
      expect((await tests.results(id, true))?.summary.asExpected).toBe(2);

      const saved = await save(1);
      const other = await save(2, config({ systemPrompt: 'Wobble' }));
      expect((await tests.results(saved.id, false))?.summary.asExpected).toBe(
        2,
      );
      expect((await tests.results(other.id, false))?.run).toBeNull();
      expect(await tests.tested([saved.id, other.id])).toEqual(
        new Set([saved.id]),
      );
    });

    it('a test is judged by today’s ranges, and says how many working stories changed since it ran (REQ-AIC-074)', async () => {
      // One test a minute ago and one dated a minute from now: the changes fall between them.
      const earlier = await save(1);
      const later = await save(2, config({ systemPrompt: 'Wobble' }));
      for (const [{ id }, at] of [
        [earlier, Date.now() - MINUTE],
        [later, Date.now() + MINUTE],
      ] as const) {
        await rate(ratingId(at, 1), 'ratingTestStory:good1', id, { main: 90 });
        await rate(ratingId(at, 2), 'ratingTestStory:good2', id, { main: 90 });
      }
      const found = async ({ id }: { id: string }) => {
        const all = await tests.results(id, false);
        expect(JSON.stringify(all)).not.toContain('changedAt');
        return [all?.changedSinceRun, all?.summary.asExpected];
      };
      expect(await found(earlier)).toEqual([0, 2]);
      await run(
        migrator,
        `UPDATE ratingTestStory:good2, ratingTestStory:keptgood
           SET expected.min = 95, changedBy = user:other`,
      );
      expect(await found(earlier)).toEqual([1, 1]);
      expect(await found(later)).toEqual([0, 1]);
    });

    it('gives nothing but counts about a story kept back for the final check (REQ-AIC-008)', async () => {
      const { id } = await save(1);
      const at = Date.now();
      const kept = ratingId(at, 1);
      await rate(kept, 'ratingTestStory:keptgood', id, { main: 50 });
      await rate(ratingId(at, 2), 'ratingTestStory:keptbad', id, { main: 10 });
      const found = await tests.results(id, true);
      expect(found?.finalCheck).toMatchObject({
        run: { total: 2, rated: 2, finished: true },
        summary: { asExpected: 1, total: 2, goodMarkedDown: 1 },
      });
      expect(found?.run).toBeNull();
      expect(JSON.stringify(found)).not.toMatch(/kept/);
      expect(await ratings.byId(kept, true)).toBeUndefined();
    });
  });

  describe('asking for ratings', () => {
    const code = (work: Promise<unknown>) =>
      work.then(
        () => 'asked',
        (err: HttpException) =>
          (err.getResponse() as { code?: string }).code ?? err.getStatus(),
      );

    it('a test asks for every story of its set at one moment, and not again while it runs (REQ-AIC-006, REQ-AIC-008)', async () => {
      const { id } = await save(1);
      const checks = checksIn('test-stories');
      const { startedAt, total } = await checks.test(id, 'working');
      expect(total).toBe(4);
      expect(sent.map((j) => j.subject.id).sort()).toEqual([
        'bad1',
        'bad2',
        'good1',
        'good2',
      ]);
      for (const job of sent.slice(0, 2)) {
        await rate(
          job.ratingId,
          `ratingTestStory:${job.subject.id}`,
          job.configId ?? '',
          { main: 50 },
        );
      }
      expect((await tests.results(id, false))?.run).toMatchObject({
        startedAt,
        rated: 2,
        finished: false,
      });
      expect(await code(checks.test(id, 'working'))).toBe(
        'test_run_in_progress',
      );
      expect(await checks.test(id, 'heldBack')).toMatchObject({ total: 2 });
    });

    it('checks a story with the version in use or a draft, not with an earlier version (REQ-AIC-004)', async () => {
      const old = await save(1);
      const live = await save(2);
      const trial = await save(null, config({ systemPrompt: 'Draft' }));
      const checks = checksIn('all');
      const story = { kind: 'story', id: 'ann_s' } as const;
      expect(await code(checks.check(old.id, story))).toBe('not_current');
      for (const { id } of [live, trial]) {
        const { ratingId } = await checks.check(id, story);
        expect(sent.at(-1)).toEqual({ ratingId, subject: story, configId: id });
      }
    });

    it('never sends a story its owner hasn’t sent, one kept back, or anything the switch holds', async () => {
      const { id } = await save(1);
      const ask = (mode: AiCheckMode, kind: 'story' | 'testStory', s: string) =>
        code(checksIn(mode).check(id, { kind, id: s }));
      expect(await ask('all', 'story', 'ann_draft')).toBe(404);
      expect(await ask('all', 'testStory', 'keptbad')).toBe(404);
      expect(await ask('test-stories', 'story', 'ann_s')).toBe('ai_check_off');
      expect(await ask('off', 'testStory', 'good1')).toBe('ai_check_off');
      expect(await code(checksIn('off').test(id, 'working'))).toBe(
        'ai_check_off',
      );
      expect(sent).toEqual([]);
      expect(await ask('test-stories', 'testStory', 'good1')).toBe('asked');
    });
  });

  describe('one rating', () => {
    it('is there once it is made, with its areas; a draft’s only for an Admin (REQ-AIC-004)', async () => {
      const live = await save(1);
      const trial = await save(null, config({ systemPrompt: 'Draft' }));
      const [a, b] = [ratingId(Date.now(), 1), ratingId(Date.now() + 1, 1)];
      expect(await ratings.byId(a, true)).toBeUndefined();
      await rate(a, 'story:ann_s', live.id, { main: 35 });
      await rate(b, 'story:ann_s', trial.id, { main: 60 });
      expect(await ratings.byId(a, false)).toMatchObject({
        main: 35,
        subject: { kind: 'story', id: 'ann_s' },
        config: { version: 1, areas: [{ title: 'Area one' }, {}] },
      });
      expect(await ratings.byId(b, false)).toBeUndefined();
      expect(await ratings.byId(b, true)).toMatchObject({ main: 60 });
    });

    it('the map opens on the story last rated with a saved version, never a draft’s or a test story (REQ-AIC-009)', async () => {
      const live = await save(1);
      const trial = await save(null, config({ systemPrompt: 'Draft' }));
      const at = Date.now();
      await rate(ratingId(at, 1), 'story:ann_s', trial.id, { main: 35 });
      await rate(ratingId(at, 2), 'ratingTestStory:good1', live.id, {
        main: 35,
      });
      expect(await configs.lastCheckedStory()).toBeNull();
      await rate(ratingId(at, 3), 'story:ann_s', live.id, { main: 35 });
      expect(await configs.lastCheckedStory()).toBe('ann_s');
    });
  });

  describe('a story’s rating', () => {
    const stateOf = async (id: string, mode: AiCheckMode = 'all', now?: Date) =>
      aiCheckState(
        (await storyRatings.story(id)).facts,
        checksIn(mode).ratesStories,
        now,
      );
    const list = async (over: Partial<ListQuery> = {}) =>
      (
        await moderation.list({
          state: 'pending',
          sort: 'rating',
          themes: [],
          format: undefined,
          q: undefined,
          after: undefined,
          take: 50,
          drafts: false,
          ...over,
        })
      ).rows;

    it('shows the newest since the story was last sent, never a draft’s, and lists every run (REQ-AIC-032, REQ-AIC-035)', async () => {
      const { id } = await save(1);
      const trial = await save(null, config({ systemPrompt: 'Draft' }));
      await rate(ratingId(Date.now(), 1), 'story:ann_s', id, { main: 30 });
      await rate(ratingId(Date.now(), 2), 'story:ann_s', id, { main: 40 });
      await rate(ratingId(Date.now(), 3), 'story:ann_s', trial.id, { main: 5 });
      expect(await stateOf('ann_s')).toMatchObject({
        state: 'rated',
        main: 40,
      });
      expect(
        (await list()).find((r) => r.id === 'ann_s')?.rating?.rating?.main,
      ).toBe(40);

      await step(ann, 'ann_s', 'editStarted');
      await submit(ann, 'ann_s');
      expect((await stateOf('ann_s')).state).toBe('queued');
      const { runs } = await storyRatings.story('ann_s');
      expect(runs.map((r) => [r.main, r.config.version])).toEqual([
        [40, 1],
        [30, 1],
      ]);
      // "Check again": the version in use, and the answer names the rating to wait for.
      const { ratingId: asked } = await checksIn('all').again('ann_s');
      expect(sent).toEqual([
        {
          ratingId: asked,
          subject: { kind: 'story', id: 'ann_s' },
          configId: id,
        },
      ]);
    });

    it('says why there is none: queued, lost, off, failed or paused until next month (REQ-AIC-033)', async () => {
      const { id } = await save(1);
      const later = (ms: number) => new Date(Date.now() + ms);
      expect((await stateOf('ann_s')).state).toBe('queued');
      expect((await stateOf('ann_s', 'all', later(11 * MINUTE))).state).toBe(
        'failed',
      );
      expect((await stateOf('ann_s', 'test-stories')).state).toBe('off');

      await rate(ratingId(Date.now(), 1), 'story:ann_s', id, {
        error: 'unavailable',
      });
      expect((await stateOf('ann_s', 'off')).state).toBe('failed');
      await rate(ratingId(Date.now(), 2), 'story:ann_s', id, {
        error: 'paused',
      });
      const { facts } = await storyRatings.story('ann_s');
      expect(facts.rating?.error).toBe('paused');
      const december: RatingFacts = {
        ...facts,
        rating: { error: 'paused', at: '2026-12-31T23:59:00Z' },
      };
      expect(
        aiCheckState(december, true, new Date('2026-12-31T23:59:59Z')),
      ).toMatchObject({ state: 'paused', resumesOn: '2027-01-01' });
      expect(
        aiCheckState(december, true, new Date('2027-01-01T00:00:00Z')).state,
      ).toBe('failed');
    });

    it('a video waits for its transcript, then is queued from when it was made; without one it can’t be checked (REQ-AIC-033, REQ-AIC-037)', async () => {
      await save(1);
      await draft(ann, 'ann_v', { primaryFormat: 'video', body: undefined });
      await run(
        migrator,
        `CREATE storyFile:vid CONTENT { story: story:ann_v, person: user:ann, format: 'video',
           contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d };
         UPDATE story:ann_v SET mediaFile = storyFile:vid;`,
      );
      await submit(ann, 'ann_v');
      const code = () =>
        checksIn('all')
          .again('ann_v')
          .then(
            () => 'asked',
            (err: HttpException) =>
              (err.getResponse() as { code: string }).code,
          );
      const reentered = async () => {
        sent = [];
        await checksIn('all').reenteredReview('ann_v');
        return sent.length;
      };
      expect((await stateOf('ann_v')).state).toBe('waitingForTranscript');
      expect(await reentered()).toBe(0);
      expect(await code()).toBe('transcript_not_ready');
      await processed(workflow, 'ann_v', { transcribed: false });
      await answered(workflow, 'ann_v');
      expect((await stateOf('ann_v')).state).toBe('missingTranscript');
      expect(await code()).toBe('transcript_unavailable');
      expect(await reentered()).toBe(0);
      await run(
        workflow,
        `UPDATE storyFile:vid SET transcript = [{ startMs: 0, text: 'Xyzzy' }]`,
      );
      expect((await stateOf('ann_v')).state).toBe('queued');
      expect(await code()).toBe('asked');
      expect(await reentered()).toBe(1);
    });

    it('sorts the waiting stories lowest rating first, unrated last, across pages (REQ-AIC-034)', async () => {
      const { id } = await save(1);
      for (const s of ['ann_1', 'ann_2', 'ann_3', 'ann_4']) {
        await draft(ann, s);
        await submit(ann, s);
      }
      await rate(ratingId(Date.now(), 1), 'story:ann_1', id, { main: 60 });
      await rate(ratingId(Date.now(), 2), 'story:ann_2', id, { main: 20 });
      await rate(ratingId(Date.now(), 3), 'story:ann_3', id, { main: 60 });
      await rate(ratingId(Date.now(), 4), 'story:ann_4', id, {
        error: 'unavailable',
      });
      const all = (await list()).map((r) => r.id);
      expect(all.slice(0, 3)).toEqual(['ann_2', 'ann_1', 'ann_3']);
      expect(all.indexOf('ann_s')).toBeLessThan(all.indexOf('ann_4'));

      /** Every page of one story each, as the route pages them; `between` runs after the first. */
      const paged = async (between?: () => Promise<unknown>) => {
        const ids: string[] = [];
        let after: ListQuery['after'];
        for (;;) {
          const [row] = await list({ take: 1, after });
          if (!row || ids.length > all.length) return ids;
          ids.push(row.id);
          if (ids.length === 1) await between?.();
          after = decodeCursor(encodeCursor('rating', row), 'rating');
        }
      };
      expect(await paged()).toEqual(all);
      // Ratings that land between two pages wait for the next first page: none repeats or is skipped.
      expect(
        await paged(async () => {
          await rate(ratingId(Date.now(), 5), 'story:ann_2', id, { main: 90 });
          await rate(ratingId(Date.now(), 6), 'story:ann_4', id, { main: 10 });
          await rate(ratingId(Date.now(), 7), 'story:ann_3', id, {
            error: 'unavailable',
          });
        }),
      ).toEqual(all);
      expect((await list()).map((r) => r.id).slice(0, 3)).toEqual([
        'ann_4',
        'ann_1',
        'ann_2',
      ]);
    });

    it('a story that isn’t waiting and has no rating shows nothing, and none is asked for (REQ-AIC-033, REQ-AIC-037)', async () => {
      await draft(ann, 'ann_r');
      await submit(ann, 'ann_r');
      await step(adminDb, 'ann_r', 'rejected');
      expect((await stateOf('ann_r')).state).toBeNull();
      await checksIn('all').reenteredReview('ann_r');
      expect(sent).toEqual([]);
    });
  });
});
