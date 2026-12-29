import { API_OPTIONS } from '@heisreal/http';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  answered,
  buildWorld,
  draft,
  processed,
  rows,
  run,
  step,
  submit,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { MediaUrls } from '@heisreal/story-cards';
import { BUNNY_STREAM } from '@heisreal/story-cards/bunny-stream';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { STORY_PICTURES } from '../src/app/moderation/story-media';

type Role = 'Moderator' | 'Admin';
const ROLES: Role[] = ['Moderator', 'Admin'];

/** The video host doesn't answer: the database's own refusals, which come first, are what's tested. */
const noAnswer = async () => {
  throw new Error('Bunny answered 503');
};

/**
 * "Processing / cooldown" (`state=processing`): the waiting stories a Moderator can't approve yet,
 * by the database's own approval rules, through api-admin's real AppModule on its own login.
 */
describe('moderation, the stories that can’t be approved yet (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: NestExpressApplication;
  let url: string;
  let ann: Surreal;
  let migrator: Surreal;
  let workflow: Surreal;
  /** api-admin's own connection. */
  let service: Surreal;

  async function call(
    method: 'GET' | 'POST',
    path: string,
    {
      role = 'Moderator' as Role,
      body,
      ifMatch,
    }: { role?: Role; body?: unknown; ifMatch?: string } = {},
  ) {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${clerk.token('user_mod', { role })}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(ifMatch ? { 'if-match': ifMatch } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    expect(await contract.check(method, res), `${method} ${path}`).toEqual([]);
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const answer = (text ? JSON.parse(text) : undefined) as any;
    return { status: res.status, body: answer };
  }
  const list = async (query: string, role?: Role) =>
    (await call('GET', `/v1/moderation/stories?${query}`, { role })).body;
  const ids = async (query: string, role?: Role): Promise<string[]> =>
    (await list(query, role)).data.map((s: { id: string }) => s.id);
  /** Each story on the tab with why it waits. */
  const waits = async () =>
    Object.fromEntries(
      (await list('state=processing&limit=50')).data.map(
        (s: { id: string; approvalWait: unknown }) => [s.id, s.approvalWait],
      ),
    );

  /** The same, as each story's own page says it. */
  const pageWait = async (id: string, role?: Role) => {
    const { status, body } = await call('GET', `/v1/moderation/stories/${id}`, {
      role,
    });
    expect(status, id).toBe(200);
    return body.approvalWait;
  };

  const fileOf = (id: string) => `${id}-media`;

  /**
   * Ann's story, sent, with a video or audio file uploaded `ago`; still being processed, with the
   * check its sending opened.
   */
  const sent = async (id: string, format: 'video' | 'audio', ago = '1d') => {
    await draft(ann, id, { primaryFormat: format, body: undefined });
    await run(
      migrator,
      `CREATE type::record('storyFile', $file) CONTENT {
         story: type::record('story', $id), person: user:ann, format: $format,
         contentType: 'x/y', sizeBytes: 1000, storyVersion: 1,
         at: time::now() - <duration> $ago };
       UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $file);`,
      { id, format, ago, file: fileOf(id) },
    );
    await submit(ann, id);
  };
  /** Its transcript is being made. */
  const transcribing = (id: string) =>
    run(
      workflow,
      `RETURN fn::media::queue_job(type::record('storyFile', $file), 'transcribe', 'submitted')`,
      { file: fileOf(id) },
    );
  const reopenCheck = (id: string) =>
    run(
      workflow,
      `RETURN fn::media::queue_job(type::record('storyFile', $file), 'check', 'resent')`,
      { file: fileOf(id) },
    );
  const pictureOf = (id: string) => `stories/${id}/${'a'.repeat(32)}.webp`;
  /** The story's picture is one the video host doesn't show yet. */
  const newPicture = (id: string) =>
    run(
      migrator,
      `CREATE type::record('storyFile', $path) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'image',
         contentType: 'image/webp', sizeBytes: 1000, storyVersion: 1, width: 900, height: 1200,
         processing: 'ready', at: time::now() - 1d };
       UPDATE type::record('story', $id) SET image = { file: type::record('storyFile', $path) };`,
      { id, path: pictureOf(id) },
    );
  /** Its file's check gave up on our side, and so did each nightly retry. */
  const oursGaveUp = async (id: string) => {
    for (let n = 0; n <= 3; n++) {
      await run(
        migrator,
        `CREATE mediaJob CONTENT { file: type::record('storyFile', $file), kind: 'check',
           reasons: ['resent'], outcome: 'gave_up', doneAt: time::now(),
           errorType: 'worker_error' }`,
        { file: fileOf(id) },
      );
    }
  };
  /** When its upload link's wait ends, as the approval says it (rounded up to the second). */
  const linkEnds = async (id: string) =>
    new Date(
      (
        await rows<string>(
          migrator,
          `SELECT VALUE <string> time::ceil(reviewableFrom, 1s)
             FROM ONLY type::record('storyFile', $file)`,
          { file: fileOf(id) },
        )
      )[0],
    ).toISOString();
  const wait = (code: string, availableAt: string | null = null) => ({
    code,
    availableAt,
  });

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    // The world's own waiting stories (ann_pending, bob_pending) are written, with nothing to wait for.
    ({ ann } = await buildWorld(t));
    migrator = await t.migrator();
    workflow = await t.service('workflow');

    // One story per reason.
    await sent('unprocessed', 'audio');
    await sent('job_open', 'video');
    await processed(workflow, 'job_open');
    await reopenCheck('job_open');
    await sent('other_picture', 'video');
    await processed(workflow, 'other_picture');
    await newPicture('other_picture');
    await sent('transcribing', 'video');
    await processed(workflow, 'transcribing', { transcribed: false });
    await transcribing('transcribing');
    await sent('cooling', 'video', '1h');
    await processed(workflow, 'cooling');
    // Two reasons at once: the one with a time shows; without one, the processing.
    await sent('cooling_transcribing', 'audio', '1m');
    await processed(workflow, 'cooling_transcribing', { transcribed: false });
    await transcribing('cooling_transcribing');
    await sent('job_and_transcript', 'video');
    await processed(workflow, 'job_and_transcript', { transcribed: false });
    await transcribing('job_and_transcript');
    await reopenCheck('job_and_transcript');
    // None: processed, transcribed, its upload link ended.
    await sent('ready', 'video');
    await processed(workflow, 'ready');
    // A person must act: our side gave up for good; no transcript is coming. Each upload link is
    // still live too, which changes nothing.
    await sent('ours', 'video', '1h');
    await answered(workflow, 'ours');
    await oursGaveUp('ours');
    await sent('no_transcript', 'video', '1h');
    await processed(workflow, 'no_transcript', { transcribed: false });

    service = await t.service('api_admin');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(service)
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
      .overrideProvider(MediaUrls)
      .useValue(new MediaUrls(null))
      .overrideProvider(BUNNY_STREAM)
      .useValue({ video: noAnswer })
      .overrideProvider(STORY_PICTURES)
      .useValue({ fingerprint: noAnswer, link: () => 'https://zone.example/p' })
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

  it('a waiting story that can’t be approved yet is on this list, with why and from when, and not under Waiting for review, for Moderators and Admins (REQ-MOD-170, REQ-MOD-172)', async () => {
    const held = {
      unprocessed: wait('media_still_processing'),
      job_open: wait('media_still_processing'),
      other_picture: wait('media_not_ready'),
      transcribing: wait('transcript_not_ready'),
      cooling: wait('media_recently_uploaded', await linkEnds('cooling')),
      cooling_transcribing: wait(
        'media_recently_uploaded',
        await linkEnds('cooling_transcribing'),
      ),
      job_and_transcript: wait('media_still_processing'),
    };
    expect(await waits()).toEqual(held);
    for (const role of ROLES) {
      expect(await ids('state=processing&limit=50', role)).toEqual(
        Object.keys(held),
      );
      const waiting = await list('state=pending&limit=50', role);
      expect(
        waiting.data.map((s: { id: string; approvalWait: unknown }) => [
          s.id,
          s.approvalWait,
        ]),
      ).toEqual(
        ['ann_pending', 'bob_pending', 'ready', 'ours', 'no_transcript'].map(
          (id) => [id, null],
        ),
      );
    }
  });

  it('a story’s page gives the same wait as its row on the list, and none to a story ready, past its wait, needing a person, published or never sent (REQ-MOD-188, REQ-MOD-189)', async () => {
    for (const role of ROLES) {
      const listed = (await list('state=all&limit=50', role)).data;
      const codes = new Set<string>();
      for (const row of listed) {
        expect(await pageWait(row.id, role), row.id).toEqual(row.approvalWait);
        if (row.approvalWait) codes.add(row.approvalWait.code);
      }
      expect([...codes].sort()).toEqual([
        'media_not_ready',
        'media_recently_uploaded',
        'media_still_processing',
        'transcript_not_ready',
      ]);
      for (const id of ['ready', 'ours', 'no_transcript'])
        expect(await pageWait(id, role), id).toBeNull();
    }
    // Not waiting: neither is judged, though the draft's file is still being processed.
    await draft(ann, 'unsent', { primaryFormat: 'video', body: undefined });
    await run(
      migrator,
      `CREATE type::record('storyFile', $file) CONTENT {
         story: story:unsent, person: user:ann, format: 'video', contentType: 'x/y',
         sizeBytes: 1000, storyVersion: 1, at: time::now() };
       UPDATE story:unsent SET mediaFile = type::record('storyFile', $file);`,
      { file: fileOf('unsent') },
    );
    expect(await pageWait('unsent', 'Admin')).toBeNull();
    await run(migrator, 'DELETE story:unsent');
    const [published] = await rows<string>(
      migrator,
      `SELECT VALUE <string> record::id(id) FROM story
         WHERE currentStatus.status = 'approved' LIMIT 1`,
    );
    expect(await pageWait(published)).toBeNull();
  });

  it('the list of every state gives each waiting story its own state, with the same reason or mark as on that state’s list (REQ-MOD-160, REQ-MOD-172, REQ-MOD-174)', async () => {
    for (const role of ROLES) {
      const { data, counts } = await list('state=all&limit=50', role);
      const waiting = [
        ...(await list('state=pending&limit=50', role)).data,
        ...(await list('state=processing&limit=50', role)).data,
      ];
      expect(waiting).toHaveLength(12);
      for (const row of waiting)
        expect(data.filter((s: { id: string }) => s.id === row.id)).toEqual([
          row,
        ]);
      expect(counts.states.all).toBe(data.length);
    }
  });

  it('a story a person must act on stays under Waiting for review, even while its upload link is live (REQ-MOD-171)', async () => {
    const marked = (await list('state=pending')).data.flatMap(
      (s: { id: string; mediaProblem: string | null }) =>
        s.mediaProblem ? [[s.id, s.mediaProblem]] : [],
    );
    expect(marked).toEqual([
      ['ours', 'ours'],
      ['no_transcript', 'transcript_unavailable'],
    ]);
  });

  it('both roles are told how many stories each list holds; the filters, sorts and pages work on it as on the others (REQ-MOD-027, REQ-MOD-029, REQ-MOD-036)', async () => {
    for (const role of ROLES) {
      const { counts } = await list('state=processing&format=audio', role);
      expect(counts.states).toMatchObject({ pending: 5, processing: 7 });
      expect(counts.formats).toEqual({ video: 5, audio: 2, written: 0 });
    }
    // The same whichever list is asked for.
    expect((await list('state=rejected')).counts.states).toMatchObject({
      pending: 5,
      processing: 7,
    });
    expect((await list('state=pending')).counts.formats).toEqual({
      video: 3,
      audio: 0,
      written: 2,
    });
    const all = await ids('state=processing&limit=50');
    expect(await ids('state=processing&format=audio')).toEqual([
      'unprocessed',
      'cooling_transcribing',
    ]);
    expect(await ids('state=processing&q=TRANSCRIBING&limit=50')).toEqual([
      'transcribing',
      'cooling_transcribing',
    ]);
    expect(await ids('state=processing&sort=newest&limit=50')).toEqual(
      [...all].reverse(),
    );
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: { id: string }[]; nextCursor: string | null } =
        await list(
          `state=processing&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        );
      paged.push(...page.data.map((s) => s.id));
      cursor = page.nextCursor;
    } while (cursor && paged.length <= all.length);
    expect(paged).toEqual(all);
  });

  it('a Moderator opens a story from it; approving is refused for the reason and time the list gives (REQ-MOD-048, REQ-MOD-088, REQ-MOD-090, REQ-MOD-173)', async () => {
    const reasons = await waits();
    for (const id of ['unprocessed', 'job_open', 'transcribing', 'cooling']) {
      const opened = await call('GET', `/v1/moderation/stories/${id}`);
      expect([opened.status, opened.body.status], id).toEqual([200, 'pending']);
      const refused = await call(
        'POST',
        `/v1/moderation/stories/${id}/approve`,
        { ifMatch: `"${opened.body.reviewTag}"` },
      );
      expect(
        [refused.status, refused.body.code, refused.body.availableAt ?? null],
        id,
      ).toEqual([409, reasons[id].code, reasons[id].availableAt]);
    }
  });

  // From here on, the tests change the lists above.
  it('a story moves to Waiting for review by itself once its last reason ends, and a Moderator can send one back before that (REQ-MOD-170, REQ-MOD-173)', async () => {
    const before = await ids('state=pending&limit=50');
    // Two reasons: one ending isn't enough.
    await answeredCheck('job_and_transcript');
    expect((await waits())['job_and_transcript']).toEqual(
      wait('transcript_not_ready'),
    );
    await processed(workflow, 'job_and_transcript');
    // The upload link's wait ends.
    await run(
      migrator,
      `LET $f = type::record('storyFile', $file);
       LET $row = (SELECT * FROM ONLY $f);
       DELETE $f RETURN NONE;
       CREATE $f CONTENT object::extend($row, { reviewableFrom: time::now() }) RETURN NONE;`,
      { file: fileOf('cooling') },
    );
    const now = await ids('state=pending&limit=50');
    expect([...now].sort()).toEqual(
      [...before, 'job_and_transcript', 'cooling'].sort(),
    );
    for (const id of ['job_and_transcript', 'cooling'])
      expect(await pageWait(id), id).toBeNull();
    const left = Object.keys(await waits());
    expect(left).not.toContain('job_and_transcript');
    expect(left).not.toContain('cooling');

    const opened = await call('GET', '/v1/moderation/stories/transcribing');
    const back = await call(
      'POST',
      '/v1/moderation/stories/transcribing/request-changes',
      {
        body: {
          feedbackToSubmitter: 'Thank you. Could you say a little more?',
        },
        ifMatch: `"${opened.body.reviewTag}"`,
      },
    );
    expect(back.status).toBe(200);
    expect(Object.keys(await waits())).not.toContain('transcribing');
    expect(await ids('state=editing')).toContain('transcribing');
  });

  /** Why a person must act on it, each with the mark the list shows. */
  const ACT: Record<string, [string, (id: string) => Promise<unknown>]> = {
    ours: ['ours', oursGaveUp],
    unanswered: [
      'ours',
      async (id) => {
        await reopenCheck(id);
        await lost(id, 'check');
      },
    ],
    no_speech: [
      'transcript_unavailable',
      async (id) => {
        await transcribing(id);
        await run(
          workflow,
          `UPDATE mediaJob SET doneAt = time::now(), outcome = 'gave_up', errorType = 'other',
             lastError = 'no_speech'
             WHERE file = type::record('storyFile', $file) AND kind = 'transcribe' RETURN NONE`,
          { file: fileOf(id) },
        );
      },
    ],
    transcript_lost: [
      'transcript_unavailable',
      async (id) => {
        await transcribing(id);
        await lost(id, 'transcribe');
      },
    ],
  };
  /** The worker never answered that job: sent on every evening, the last over 12 hours ago. */
  const lost = (id: string, kind: string) =>
    run(
      migrator,
      `UPDATE mediaJob SET sends = 4, sentAt = time::now() - 13h
         WHERE file = type::record('storyFile', $file) AND kind = $kind AND doneAt = NONE
         RETURN NONE`,
      { file: fileOf(id), kind },
    );
  /** What else it can wait for, each with the refusal of its approval. */
  const WAITS: Record<string, [string, (id: string) => Promise<unknown>]> = {
    processing: [
      'media_not_ready',
      (id) =>
        run(
          workflow,
          `UPDATE type::record('storyFile', $file) SET processing = 'processing' RETURN NONE`,
          { file: fileOf(id) },
        ),
    ],
    picture: ['media_not_ready', newPicture],
    // Its picture's: the last nightly retry leaves its video no job.
    job: [
      'media_still_processing',
      async (id) => {
        await newPicture(id);
        await run(
          workflow,
          `UPDATE type::record('storyFile', $file)
             SET thumbnailOf = type::record('storyFile', $path) RETURN NONE;
           RETURN fn::media::queue_job(type::record('storyFile', $path), 'check', 'resent');`,
          { file: fileOf(id), path: pictureOf(id) },
        );
      },
    ],
    cooldown: ['media_recently_uploaded', async () => undefined],
  };
  it.each(Object.keys(ACT))(
    'a story a person must act on (%s) stays under Waiting for review with every other wait there is; its approval is refused for that wait (REQ-MOD-160, REQ-MOD-171, REQ-MOD-172)',
    async (act) => {
      const [mark, happens] = ACT[act];
      for (const [wait, [code, starts]] of Object.entries(WAITS)) {
        const id = `${act}_${wait}`;
        await sent(id, 'video', wait === 'cooldown' ? '1h' : '1d');
        await processed(workflow, id, { transcribed: mark === 'ours' });
        await happens(id);
        await starts(id);
        const row = (await list('state=pending&limit=50')).data.find(
          (s: { id: string }) => s.id === id,
        );
        expect(row, id).toMatchObject({
          mediaProblem: mark,
          approvalWait: null,
        });
        expect(await waits(), id).not.toHaveProperty(id);
        // An unanswered check is an open job itself, which approval names before the files.
        const expected =
          act === 'unanswered' && wait !== 'cooldown'
            ? 'media_still_processing'
            : code;
        const opened = await call('GET', `/v1/moderation/stories/${id}`);
        expect(opened.body.approvalWait, id).toBeNull();
        const refused = await call(
          'POST',
          `/v1/moderation/stories/${id}/approve`,
          { ifMatch: `"${opened.body.reviewTag}"` },
        );
        expect([refused.status, refused.body.code], id).toEqual([
          409,
          expected,
        ]);
      }
    },
  );

  it('a story whose video was ready before it was sent waits for the check its sending opened, which starts the transcript: nothing says the transcript couldn’t be made (REQ-MOD-160, REQ-MOD-170)', async () => {
    await sent('ready_early', 'video');
    await processed(workflow, 'ready_early', { transcribed: false });
    await reopenCheck('ready_early');
    expect((await waits())['ready_early']).toEqual(
      wait('media_still_processing'),
    );
    expect(await ids('state=pending&limit=50')).not.toContain('ready_early');
  });

  it('a story a Moderator put back in the queue is listed by when they did, and keeps the time it was last sent (REQ-MOD-072)', async () => {
    const row = async () =>
      (await list('state=pending&limit=50')).data.find(
        (s: { id: string }) => s.id === 'ready',
      );
    const sentRow = await row();
    expect(sentRow.since).toBe(sentRow.sentAt);
    const admin = await t.service('api_admin');
    await step(admin, 'ready', 'rejected');
    await step(admin, 'ready', 'returnedToQueue');
    const back = await row();
    expect(back).toMatchObject({
      action: 'returnedToQueue',
      sentAt: sentRow.sentAt,
    });
    expect(Date.parse(back.since)).toBeGreaterThan(Date.parse(back.sentAt));
    expect((await ids('state=pending&limit=50')).at(-1)).toBe('ready');
  });

  /** The next list's query has `pause` in place of `at`; answers once it is sent. Undone by the test. */
  const pauseList = (at: string, pause: string) => {
    const query = service.query.bind(service) as (
      ...args: unknown[]
    ) => unknown;
    return new Promise<void>((resolve) => {
      service.query = ((sql: string, ...args: unknown[]) => {
        if (!sql.includes(at)) return query(sql, ...args);
        resolve();
        return query(
          sql.replace(at, () => pause),
          ...args,
        );
      }) as typeof service.query;
    });
  };

  it('a transcript whose time to be made runs out while the list is being read isn’t also called one that couldn’t be made (REQ-MOD-160, REQ-MOD-170)', async () => {
    await sent('runs_out', 'video');
    await processed(workflow, 'runs_out', { transcribed: false });
    await transcribing('runs_out');
    // Unanswered (fn::media::unanswered) 5 seconds from now.
    await run(
      migrator,
      `UPDATE mediaJob SET sends = 4, sentAt = time::now() - 12h + 5s
         WHERE file = type::record('storyFile', $file) AND kind = 'transcribe'`,
      { file: fileOf('runs_out') },
    );
    void pauseList('LET $ths', 'sleep(6s); LET $ths');
    let answer;
    try {
      answer = await list('state=processing&limit=50');
    } finally {
      delete (service as Partial<Surreal>).query;
    }
    expect(
      answer.data.find((s: { id: string }) => s.id === 'runs_out'),
    ).toMatchObject({
      approvalWait: wait('transcript_not_ready'),
      mediaProblem: null,
    });
    // The next load has it under "Waiting for review".
    expect(
      (await list('state=pending&limit=50')).data.find(
        (s: { id: string }) => s.id === 'runs_out',
      ),
    ).toMatchObject({ mediaProblem: 'transcript_unavailable' });
  }, 30_000);

  it.each([
    // Before the page's stories are read, and before the format counts are.
    ['processing', 'LET $ths', 'sleep(3s); LET $ths'],
    ['pending', 'IF $drafts', 'IF (sleep(3s) ?? false) OR $drafts'],
  ])(
    'another Moderator’s decision while the %s list is being read leaves its stories and counts agreeing (REQ-MOD-027, REQ-MOD-041)',
    async (state, at, pause) => {
      const id = `decided_${state}`;
      await sent(id, 'video', state === 'processing' ? '1h' : '1d');
      await processed(workflow, id);
      const other = await t.service('api_admin');
      // The list's query waits part-way, long enough for the other connection's decision.
      const started = pauseList(at, pause);
      let answer;
      try {
        let ended = false;
        const answering = list(`state=${state}&limit=50`).finally(() => {
          ended = true;
        });
        await started;
        await new Promise((r) => setTimeout(r, 1500));
        await step(other, id, 'rejected');
        // The decision was made while the list was still being read.
        expect(ended).toBe(false);
        answer = await answering;
      } finally {
        delete (service as Partial<Surreal>).query;
      }
      // The list is as it was when the read began.
      expect(answer.data.map((s: { id: string }) => s.id)).toContain(id);
      const formats = Object.values<number>(answer.counts.formats);
      expect(answer.counts.states[state]).toBe(answer.data.length);
      expect(formats.reduce((a, b) => a + b)).toBe(answer.data.length);
      // The next load has the decision.
      expect(await ids(`state=${state}&limit=50`)).not.toContain(id);
      expect(await ids('state=rejected&limit=50')).toContain(id);
    },
  );

  /** The worker answers only its open check. */
  const answeredCheck = (id: string) =>
    run(
      workflow,
      `UPDATE mediaJob SET doneAt = time::now(), outcome = 'applied'
         WHERE file = type::record('storyFile', $file) AND kind = 'check' AND doneAt = NONE
         RETURN NONE`,
      { file: fileOf(id) },
    );
});
