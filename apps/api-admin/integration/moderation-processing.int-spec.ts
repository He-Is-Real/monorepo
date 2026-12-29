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
    await run(
      migrator,
      `LET $path = 'stories/other_picture/' + string::repeat('a', 32) + '.webp';
       CREATE type::record('storyFile', $path) CONTENT {
         story: story:other_picture, person: user:ann, format: 'image', contentType: 'image/webp',
         sizeBytes: 1000, storyVersion: 1, width: 900, height: 1200, processing: 'ready',
         at: time::now() - 1d };
       UPDATE story:other_picture SET image = { file: type::record('storyFile', $path) };`,
    );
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
    for (let n = 0; n <= 3; n++) {
      await run(
        migrator,
        `CREATE mediaJob CONTENT { file: type::record('storyFile', $file), kind: 'check',
           reasons: ['resent'], outcome: 'gave_up', doneAt: time::now(),
           errorType: 'worker_error' }`,
        { file: fileOf('ours') },
      );
    }
    await sent('no_transcript', 'video', '1h');
    await processed(workflow, 'no_transcript', { transcribed: false });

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

  // Last: it changes the lists above.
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
