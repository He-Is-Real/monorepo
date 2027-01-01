import { randomUUID } from 'node:crypto';
import { SURREAL } from '@heisreal/database';
import {
  agreeAll,
  createPeople,
  draft,
  grantUpload,
  rows,
  run,
  seedRatingConfig,
  storyText,
  submit,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import { unlistedLogFields } from '@heisreal/logging';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import {
  type AiCheckMode,
  newRatingId,
  RATING_QUEUE,
  type RatingJob,
  type RatingQueue,
} from '@heisreal/rating-queue';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { jobEvents } from '../src/app/job-events';
import { OPENROUTER, OpenRouter } from '../src/app/rating/openrouter';

const RELEASE = 'typesafe/jev-1.16-20261216';
const KEY = 'openrouter-key-for-tests';
const TRACE = '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b';

/** One made-up answer of OpenRouter's (`raw` for one that isn't JSON), or a call that never got one. */
type Answer =
  | {
      status?: number;
      body?: unknown;
      raw?: () => BodyInit;
      headers?: HeadersInit;
    }
  | Error;

const scores = (one: unknown, two: unknown, extra: object = {}): Answer => ({
  body: {
    model: RELEASE,
    answers: {
      one: { type: 'score', score: one },
      two: { type: 'score', score: two },
    },
    usage: { input_tokens: 812, cost: 0.00004 },
    ...extra,
  },
});
/** An answer, a 200 unless `more` says otherwise, whose body starts, then breaks off with `error`. */
const brokenOff = (error: Error, more: object = {}): Answer => ({
  ...more,
  raw: () => {
    let started = false;
    return new ReadableStream({
      pull: (body) => {
        if (started) return body.error(error);
        started = true;
        body.enqueue(new TextEncoder().encode('{"model":'));
      },
    });
  },
});
const refused = (status: number, limit_source?: string): Answer => ({
  status,
  body: {
    error: {
      code: status,
      message: 'Quotes Plugh',
      metadata: { limit_source },
    },
  },
});

/**
 * The AI check's rating job against a real SurrealDB, with a stand-in for OpenRouter: what is sent,
 * what is stored, and when nothing is. Made-up words only.
 */
describe('the rating job', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let pat: Surreal;
  let app: NestExpressApplication;
  let url: string;
  let mode: AiCheckMode;
  let n = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let calls: { url: string; headers: Headers; body: any }[];
  let answers: Answer[];
  let waits: number[];
  let onCall: () => Promise<unknown>;
  const queued: RatingJob[] = [];
  const queue: RatingQueue = {
    get mode() {
      return mode;
    },
    publish: async (job) => void queued.push(job),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines: Record<string, any>[] = [];
  const sink: LogSink = { write: (_severity, entry) => lines.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  /** As Pub/Sub delivers a message to a push subscription. */
  const push = async (message: unknown) =>
    (
      await fetch(`${url}/v1/rating-jobs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: {
            data: Buffer.from(JSON.stringify(message)).toString('base64'),
            messageId: '1',
          },
          subscription: 'projects/p/subscriptions/workflow-rating-jobs',
        }),
      })
    ).status;
  const job = (
    id: string,
    kind: RatingJob['subject']['kind'] = 'story',
    extra: Partial<RatingJob> = {},
  ): RatingJob => ({
    ratingId: newRatingId(),
    subject: { kind, id },
    ...extra,
  });
  const ratings = (subject: string) =>
    rows(
      migrator,
      `SELECT id, file, config, main, areaScores, error, tookMs FROM storyRating
       WHERE story = type::record($subject) ORDER BY id`,
      { subject },
    );
  const written = async () => {
    const id = `rat_${++n}`;
    await draft(pat, id);
    await run(
      pat,
      `UPDATE type::record('story', $id) SET themeRefs = [theme:hope]`,
      { id },
    );
    await submit(pat, id);
    return id;
  };
  const recorded = async () => {
    const id = `rat_${++n}`;
    const video = randomUUID();
    await draft(pat, id, { primaryFormat: 'video', body: undefined });
    await grantUpload(await t.service('api_user'), {
      video,
      story: id,
      person: 'pat',
      version: 1,
      format: 'video',
    });
    await submit(pat, id);
    return { id, video };
  };
  const PARAGRAPHS = [
    { startMs: 0, text: 'Plugh one.' },
    { startMs: 900, text: 'Plugh two.' },
  ];

  beforeAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    t = await TestDatabase.create();
    migrator = await t.migrator();
    await createPeople(t, { pat: 'user_pat', moderator: 'user_mod' });
    await trustSubmitters(t, 'pat');
    await run(
      migrator,
      `UPDATE submitterLimits:pat SET openDraftsMax = 100, uploadRequestsPerHour = 100,
         uploadsPer7Days = 100;
       CREATE theme:hope SET name = 'Theme one', category = themeCategory:other;`,
    );
    pat = await t.person('user_pat');
    await agreeAll(pat);
    await seedRatingConfig(migrator);
    await run(
      migrator,
      `LET $one = (SELECT * FROM ONLY ratingConfig:one);
       LET $areas = [{ key: 'one', title: 'Area one', guidance: 'Frobnicate' },
                     { key: 'two', title: 'Area two', guidance: 'Defrobnicate' }];
       CREATE ratingConfig:two CONTENT { version: 2, systemPrompt: 'Wobble', model: 'jev-1.16.0',
         areas: $areas, principles: $one.principles, savedBy: $one.savedBy };
       CREATE ratingConfig:draft CONTENT { systemPrompt: 'Draft wobble', model: 'jev-1.16.0',
         areas: $areas, principles: $one.principles, savedBy: $one.savedBy };
       CREATE ratingTestStory:t1 CONTENT { title: 'Test story one', body: 'Xyzzy words',
         primaryFormat: 'written', themeRefs: [theme:hope, theme:gone],
         expected: { min: 10, max: 30 }, expectedNote: 'Because plover', heldBack: true };
       CREATE ratingTestStory:t2 CONTENT { title: 'Test story two', primaryFormat: 'audio',
         transcript: $transcript, expected: { min: 10, max: 30 }, expectedNote: 'Because plover',
         heldBack: false };`,
      { transcript: PARAGRAPHS },
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('workflow'))
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .overrideProvider(RATING_QUEUE)
      .useValue(queue)
      .overrideProvider(OPENROUTER)
      .useFactory({
        factory: () =>
          new OpenRouter({
            key: async () => KEY,
            concurrency: 4,
            wait: async (ms) => void waits.push(ms),
            fetch: async (input, init) => {
              calls.push({
                url: String(input),
                headers: new Headers(init?.headers),
                body: JSON.parse(String(init?.body)),
              });
              await onCall();
              const a = answers.length > 1 ? answers.shift() : answers[0];
              if (!a || a instanceof Error) throw a ?? new Error('no answer');
              return new Response(a.raw?.() ?? JSON.stringify(a.body), {
                status: a.status ?? 200,
                headers: a.headers,
              });
            },
          }),
      })
      .compile();
    // As main.ts: the events read the trace from the parsed message.
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    app.useBodyParser('json');
    app.use(jobEvents());
    await app.listen(0);
    url = await app.getUrl();
  });
  beforeEach(() => {
    mode = 'all';
    calls = [];
    waits = [];
    answers = [scores(3, 1.52)];
    onCall = async () => undefined;
    queued.length = 0;
    lines.length = 0;
  });
  afterAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    await app?.close();
    await t?.close();
  });

  describe('a rating', () => {
    it('of a written story asks one question per area and stores whole scores, the lowest as the main one (REQ-AIC-012, REQ-AIC-013, REQ-AIC-014, REQ-AIC-015)', async () => {
      const id = await written();
      const j = job(id, 'story', { traceId: TRACE });
      expect(await push(j)).toBe(204);
      expect(await ratings(`story:${id}`)).toEqual([
        {
          id: expect.stringContaining(j.ratingId),
          config: 'ratingConfig:two',
          main: 38,
          areaScores: { one: 75, two: 38 },
          tookMs: expect.any(Number),
        },
      ]);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('https://openrouter.ai/api/v1/decisions');
      expect(calls[0].headers.get('authorization')).toBe(`Bearer ${KEY}`);
      const criteria = [
        'Clearly fails',
        'Mostly fails',
        'Unclear or mixed',
        'Mostly passes',
        'Clearly passes',
      ];
      // The whole request: no name, email or id, and nowhere else it may be answered from.
      expect(calls[0].body).toEqual({
        model: RELEASE,
        state: {
          title: expect.any(String),
          themes: ['Theme one'],
          words: storyText(id),
        },
        questions: {
          one: {
            type: 'score',
            instructions: {
              task: 'Wobble',
              area: 'Area one',
              guidance: 'Frobnicate',
            },
            criteria,
          },
          two: {
            type: 'score',
            instructions: {
              task: 'Wobble',
              area: 'Area two',
              guidance: 'Defrobnicate',
            },
            criteria,
          },
        },
        provider: {
          only: ['typesafe/zdr'],
          allow_fallbacks: false,
          zdr: true,
        },
      });
    });

    it('of a recorded story reads its transcript, and waits for it (REQ-AIC-011)', async () => {
      const { id, video } = await recorded();
      await push(job(id));
      expect(calls).toEqual([]);
      expect(await ratings(`story:${id}`)).toEqual([]);

      await run(
        migrator,
        `UPDATE type::record('storyFile', $video) SET transcript = $transcript`,
        { video, transcript: PARAGRAPHS },
      );
      await push(job(id));
      expect(calls[0].body.state.words).toBe('Plugh one.\n\nPlugh two.');
      expect(await ratings(`story:${id}`)).toMatchObject([
        { main: 38, file: expect.stringContaining(video) },
      ]);
    });

    it('of a test story never sends what we expect of it, and leaves out a deleted theme', async () => {
      await push(job('t1', 'testStory', { configId: 'draft' }));
      expect(calls[0].body.state).toEqual({
        title: 'Test story one',
        themes: ['Theme one'],
        words: 'Xyzzy words',
      });
      expect(JSON.stringify(calls[0].body)).not.toMatch(
        /plover|expected|heldBack|t1/,
      );
      expect(calls[0].body.questions.one.instructions.task).toBe(
        'Draft wobble',
      );
      expect(await ratings('ratingTestStory:t1')).toMatchObject([
        { config: 'ratingConfig:draft', main: 38 },
      ]);
      await push(job('t2', 'testStory'));
      expect(calls[1].body.state.words).toBe('Plugh one.\n\nPlugh two.');
    });

    it('asked for once is made once, however often its message comes; asked for again, it is made again (REQ-AIC-016)', async () => {
      const id = await written();
      const first = job(id);
      await Promise.all([push(first), push(first)]);
      await push(first);
      expect(calls).toHaveLength(1);
      await push(job(id));
      expect(await ratings(`story:${id}`)).toHaveLength(2);
    });

    it('already stored by an earlier copy of the service is left as it is', async () => {
      const id = await written();
      const j = job(id);
      await run(
        migrator,
        `CREATE type::record('storyRating', $id) CONTENT { story: type::record('story', $story),
           config: ratingConfig:one, main: 5, tookMs: 1 }`,
        { id: j.ratingId, story: id },
      );
      expect(await push(j)).toBe(204);
      expect(await ratings(`story:${id}`)).toMatchObject([{ main: 5 }]);
    });

    it('calls OpenRouter for at most four stories at once', async () => {
      let now = 0;
      let most = 0;
      onCall = async () => {
        most = Math.max(most, ++now);
        await new Promise((r) => setTimeout(r, 20));
        now--;
      };
      await Promise.all(
        Array.from({ length: 10 }, () => push(job('t2', 'testStory'))),
      );
      expect(calls).toHaveLength(10);
      expect(most).toBe(4);
    });
  });

  describe('nothing is sent', () => {
    it.each<[AiCheckMode, RatingJob['subject']['kind']]>([
      ['off', 'story'],
      ['off', 'testStory'],
      ['test-stories', 'story'],
    ])('with the switch at %s, of a %s', async (m, kind) => {
      const id = kind === 'story' ? await written() : 't2';
      const before = await ratings(`ratingTestStory:t2`);
      mode = m;
      expect(await push(job(id, kind))).toBe(204);
      expect(calls).toEqual([]);
      expect(await ratings(`story:${id}`)).toEqual([]);
      expect(await ratings(`ratingTestStory:t2`)).toEqual(before);
    });

    it('for a story, test story or configuration that is gone, or a message that isn’t a rating job', async () => {
      for (const message of [
        job('gone'),
        job('gone', 'testStory'),
        job(await written(), 'story', { configId: 'gone' }),
        { ratingId: 'x', subject: { kind: 'story', id: 'y' } },
        { ratingId: newRatingId(), subject: { kind: 'user', id: 'pat' } },
        { ratingId: newRatingId(), subject: { kind: 'story', id: 'a b' } },
        { ratingId: newRatingId() },
        'plain text',
      ])
        expect(await push(message)).toBe(204);
      expect(calls).toEqual([]);
    });
  });

  describe('a failure', () => {
    /** Rates a new story with OpenRouter answering `given`, and gives the one row it leaves. */
    const failed = async (...given: Answer[]) => {
      answers = given;
      const id = await written();
      expect(await push(job(id))).toBe(204);
      const [row, ...more] = await ratings(`story:${id}`);
      expect(more).toEqual([]);
      if (row?.['error']) {
        expect(row).not.toHaveProperty('main');
        expect(row).not.toHaveProperty('areaScores');
      }
      return row?.['error'];
    };

    it('that may pass is tried three times in all, then stored (REQ-AIC-017)', async () => {
      for (const a of [
        new TypeError('fetch failed'),
        brokenOff(new TypeError('terminated')),
        brokenOff(new DOMException('timed out', 'TimeoutError')),
        ...[408, 429, 500, 502, 503, 524, 529].map((s) => refused(s)),
        refused(402, 'openrouter_in_flight_budget'),
      ]) {
        calls = [];
        waits = [];
        expect(await failed(a)).toBe('unavailable');
        expect(calls).toHaveLength(3);
        expect(waits).toEqual([2_000, 8_000]);
      }
      expect(lines.filter((l) => l['event'] === 'retry_limit')).toHaveLength(
        11,
      );
    });

    it('that passes leaves only the rating, and OpenRouter’s own wait is kept to, up to 15 seconds', async () => {
      const busy = (seconds: string): Answer => ({
        ...(refused(429) as object),
        headers: { 'retry-after': seconds },
      });
      expect(await failed(busy('5'), busy('60'), scores(4, 4))).toBeUndefined();
      expect(waits).toEqual([5_000, 15_000]);
    });

    it('whose error breaks off still counts by its status: refused at once, or OpenRouter’s own wait kept to', async () => {
      const gone = new TypeError('terminated');
      expect(await failed(brokenOff(gone, { status: 401 }))).toBe('refused');
      expect(calls).toHaveLength(1);
      waits = [];
      const busy = brokenOff(gone, {
        status: 429,
        headers: { 'retry-after': '13' },
      });
      expect(await failed(busy, scores(4, 4))).toBeUndefined();
      expect(waits).toEqual([13_000]);
    });

    it('because the month’s money is spent pauses it after one call (REQ-AIC-018)', async () => {
      for (const a of [
        refused(402, 'openrouter_key_limit'),
        refused(403, 'openrouter_key_limit'),
        refused(403, 'openrouter_workspace_budget'),
      ]) {
        calls = [];
        expect(await failed(a)).toBe('paused');
        expect(calls).toHaveLength(1);
      }
    });

    it.each<[string, Answer, string]>([
      ['an empty account', refused(402, 'openrouter_credits'), 'no_credit'],
      ['a bad request', refused(400), 'refused'],
      ['a refused key', refused(401), 'refused'],
      ['a forbidden call', refused(403), 'refused'],
      ['a model it may not use', refused(404), 'refused'],
      ['a story too long', refused(413), 'refused'],
      ['an error inside a 200', { body: { error: { code: 400 } } }, 'refused'],
      [
        'another release answering',
        scores(3, 3, { model: 'typesafe/jev-1.17' }),
        'wrong_model',
      ],
      ...[undefined, null, 7, { name: RELEASE }].map(
        (model): [string, Answer, string] => [
          `a model given as ${JSON.stringify(model)}`,
          scores(3, 3, { model }),
          'bad_answer',
        ],
      ),
      [
        'only part of the story read',
        scores(3, 3, { truncated: true }),
        'bad_answer',
      ],
      ['a score too high', scores(3, 4.1), 'bad_answer'],
      ['a score below 0', scores(-0.1, 3), 'bad_answer'],
      ['a score that is text', scores('3', 3), 'bad_answer'],
      [
        'one area refused',
        scores(3, 3, {
          answers: {
            one: { type: 'score', score: 3 },
            two: { type: 'refusal' },
          },
        }),
        'bad_answer',
      ],
      [
        'one area missing',
        scores(3, 3, { answers: { one: { type: 'score', score: 3 } } }),
        'bad_answer',
      ],
      ['an answer with nothing in it', { body: null }, 'bad_answer'],
      [
        'an answer that isn’t JSON',
        { raw: () => '<p>Plugh</p>' },
        'bad_answer',
      ],
    ])(
      'on %s is stored after one call, with no scores',
      async (_, a, error) => {
        expect(await failed(a)).toBe(error);
        expect(calls).toHaveLength(1);
      },
    );

    it('of a configuration naming a model we don’t know makes no call', async () => {
      const id = await written();
      await push(job(id, 'story', { configId: 'one' }));
      expect(calls).toEqual([]);
      expect(await ratings(`story:${id}`)).toMatchObject([
        { error: 'model_unknown' },
      ]);
    });

    it('a story deleted while it is rated gets no row', async () => {
      const id = await written();
      onCall = () => run(migrator, `DELETE type::record('story', $id)`, { id });
      expect(await push(job(id))).toBe(204);
      expect(calls).toHaveLength(1);
      expect(await ratings(`story:${id}`)).toEqual([]);
    });
  });

  it('the log says what happened and what it cost, in the asking request’s trace, and never the words, the prompt or OpenRouter’s message', async () => {
    const id = await written();
    await push(job(id, 'story', { traceId: TRACE }));
    answers = [refused(400)];
    await push(job(id));
    await vi.waitFor(() =>
      expect(lines.filter((l) => l['event'] === 'job')).toHaveLength(2),
    );
    expect(lines[0]).toMatchObject({
      severity: 'INFO',
      ref: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
      action: 'rating.story',
      job: { name: 'rating', result: 'rated' },
      story: { id },
      rating: { config_id: 'two', model: RELEASE, input_tokens: 812 },
      external: { openrouter: { calls: 1, status: 200 } },
    });
    expect(lines[1]).toMatchObject({
      severity: 'ERROR',
      job: { name: 'rating', result: 'refused' },
    });
    expect(JSON.stringify(lines)).not.toMatch(
      /Text of|Wobble|Area one|Frobnicate|Plugh|openrouter-key/,
    );
    expect(unlistedLogFields(lines)).toEqual([]);
  });

  it('the log never holds a model name we didn’t ask for: an answer could put anything there', async () => {
    const id = await written();
    answers = [scores(3, 3, { model: `Plugh ${storyText(id)}` })];
    await push(job(id));
    await vi.waitFor(() =>
      expect(lines.filter((l) => l['event'] === 'job')).toHaveLength(1),
    );
    expect(lines[0]).toMatchObject({
      job: { result: 'wrong_model' },
      rating: { model: 'other', input_tokens: 812 },
    });
    expect(JSON.stringify(lines)).not.toMatch(/Plugh|Text of/);
  });

  describe('when a transcript is stored', () => {
    /** An open transcribe job of `video`. */
    const transcribeJob = async (video: string) => {
      const [jobId] = await rows<string>(
        migrator,
        `LET $f = type::record('storyFile', $video);
         CREATE type::record('mediaJob', $id) CONTENT { file: $f, kind: 'transcribe',
           reasons: ['submitted'] } RETURN NONE;
         RETURN $id;`,
        { video, id: newRatingId() },
      );
      return jobId;
    };
    /** The worker's transcript of `video`, answered to that job. */
    const transcribed = async (jobId: string, video: string) => {
      const res = await fetch(`${url}/v1/media-jobs/${jobId}/transcript`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          videoId: video,
          language: 'en',
          paragraphs: PARAGRAPHS,
          captions: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nPlugh\n',
        }),
      });
      expect(await res.json()).toEqual({ outcome: 'applied' });
    };

    it('a rating of its story is asked for (REQ-AIC-011)', async () => {
      const { id, video } = await recorded();
      await transcribed(await transcribeJob(video), video);
      expect(queued).toMatchObject([{ subject: { kind: 'story', id } }]);
    });

    it('and the worker sends it again because our reply was lost, no second rating is asked for', async () => {
      const { video } = await recorded();
      const jobId = await transcribeJob(video);
      await transcribed(jobId, video);
      await transcribed(jobId, video);
      expect(queued).toHaveLength(1);
    });
  });
});
