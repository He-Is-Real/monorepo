import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  agreeAll,
  createPeople,
  draft,
  edit,
  grantUpload,
  loadApproval,
  processed,
  rows,
  statusOf,
  step,
  submit,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import { API_OPTIONS, RATE_LIMITS_ACTIVE } from '@heisreal/http';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import {
  BUNNY_CAPTIONS,
  type BunnyCaptions,
} from '@heisreal/story-cards/captions';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import {
  BUNNY_WEBHOOK_CONFIG,
  MEDIA_JOBS,
  type MediaJob,
  type MediaJobs,
  sendStoryJobs,
} from '../src/app/media/bunny-webhook';
import { apiUserWideEvents } from '../src/app/wide-events';

/**
 * Bunny's webhook through api-user's real AppModule (media-worker-final.html, steps 1-3): the job
 * is written to the mediaJob table first, then sent on media-jobs with its id (in order per
 * story), then its send is recorded; a send that fails leaves the job in the table. Pub/Sub is an
 * in-memory stand-in that records what it was given and can be made to fail.
 */
class FakeQueue implements MediaJobs {
  readonly sent: { job: MediaJob; orderingKey: string }[] = [];
  failing = false;
  async publish(job: MediaJob, orderingKey: string) {
    if (this.failing) throw new Error('Pub/Sub answered 503');
    this.sent.push({ job, orderingKey });
  }
}

/** The caption languages each video has at Bunny; only listing and deleting are used here. */
class FakeCaptions implements BunnyCaptions {
  readonly has = new Map<string, string[]>();
  async listCaptions(video: string) {
    return this.has.get(video) ?? [];
  }
  async addCaptions() {
    throw new Error('a new upload puts no captions at Bunny');
  }
  async deleteCaptions(video: string, srclang: string) {
    this.has.set(
      video,
      (this.has.get(video) ?? []).filter((l) => l !== srclang),
    );
  }
}

const KEY = 'a1b2c3d4-read-only-library-key';
const LIBRARY = 789855;

describe('Bunny webhook: the job is written, then sent', () => {
  const contract = new Contract('api-user.yaml');
  const queue = new FakeQueue();
  const captions = new FakeCaptions();
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let workflow: Surreal;
  let app: INestApplication;
  let url: string;
  let n = 0;

  async function notice(
    videoGuid: string,
    status: number,
    traceparent?: string,
    // Bunny's time of the event: the same each time it sends the notice.
    timestamp: string | undefined = '2026-11-07T10:00:00Z',
  ) {
    const body = JSON.stringify({
      VideoLibraryId: LIBRARY,
      VideoGuid: videoGuid,
      Status: status,
      EventId: `evt_${++n}`,
      Timestamp: timestamp,
    });
    const res = await fetch(`${url}/v1/webhooks/bunny`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-bunnystream-signature': createHmac('sha256', KEY)
          .update(body)
          .digest('hex'),
        'x-bunnystream-signature-version': 'v1',
        'x-bunnystream-signature-algorithm': 'hmac-sha256',
        ...(traceparent ? { traceparent } : {}),
      },
      body,
    });
    expect(await contract.check('POST', res), 'POST webhook').toEqual([]);
    return res.status;
  }

  /** A video draft of pat's whose file is the Bunny video it returns. */
  async function videoDraft() {
    const story = `wh_${++n}`;
    const video = randomUUID();
    const pat = await t.person('user_pat');
    await draft(pat, story, { primaryFormat: 'video', body: undefined });
    expect(
      await grantUpload(apiUser, { video, story, person: 'pat', version: 1 }),
    ).toMatchObject({ ok: true });
    return { story, video };
  }
  const jobs = (video: string) =>
    rows(
      migrator,
      `SELECT record::id(id) AS id, kind, reasons, sends, sentAt != NONE AS sent, doneAt
       FROM mediaJob WHERE file = type::record('storyFile', $video)`,
      { video },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    const clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    workflow = await t.service('workflow');
    await createPeople(t, { pat: 'user_pat' });
    await trustSubmitters(t, 'pat');
    await agreeAll(await t.person('user_pat'));
    await rows(
      migrator,
      `UPSERT submitterLimits:pat SET user = user:pat, openDraftsMax = 100,
         uploadRequestsPerHour = 100, uploadsPer7Days = 100`,
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(apiUser)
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
      .overrideProvider(BUNNY_WEBHOOK_CONFIG)
      .useValue({ libraryId: LIBRARY, readonlyKey: async () => KEY })
      .overrideProvider(MEDIA_JOBS)
      .useValue(queue)
      .overrideProvider(BUNNY_CAPTIONS)
      .useValue(captions)
      // Limits on, as on Cloud Run: the webhooks' 600 a minute per address (REQ-LIM-018).
      .overrideProvider(RATE_LIMITS_ACTIVE)
      .useValue(true)
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    // Each request's wide event, as main.ts adds it: its trace id goes in the message (LG-11).
    app.use(apiUserWideEvents());
    await app.listen(0);
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });
  beforeEach(() => {
    queue.sent.length = 0;
    queue.failing = false;
  });

  it('"finished" writes a check job, sends it with its id and the request\'s trace id in story order, then records the send (LG-11)', async () => {
    const { story, video } = await videoDraft();
    const traceId = '019ad2c4b7e07a3c9f1e2d3c4b5a6978';

    expect(await notice(video, 3, `00-${traceId}-1a2b3c4d5e6f7a8b-01`)).toBe(
      200,
    );

    const [job] = await jobs(video);
    expect(job).toMatchObject({
      kind: 'check',
      reasons: ['bunny_finished'],
      sends: 1,
      sent: true,
    });
    expect(queue.sent).toEqual([
      {
        job: {
          jobId: job['id'],
          kind: 'check',
          videoId: video,
          eventId: `evt_${n}`,
          traceId,
        },
        orderingKey: story,
      },
    ]);
  });

  it('a "deleted" notice for a file with an open job joins it and sends it again', async () => {
    const { video } = await videoDraft();
    await notice(video, 3);

    expect(await notice(video, 32)).toBe(200);

    expect(await jobs(video)).toEqual([
      expect.objectContaining({
        reasons: ['bunny_finished', 'bunny_deleted'],
        sends: 2,
      }),
    ]);
    expect(queue.sent.map((s) => s.job.jobId)).toEqual([
      (await jobs(video))[0]['id'],
      (await jobs(video))[0]['id'],
    ]);
  });

  it('a send that fails answers 503 and leaves the job in the table, not marked sent', async () => {
    const { video } = await videoDraft();
    queue.failing = true;

    expect(await notice(video, 5)).toBe(503);

    expect(await jobs(video)).toEqual([
      expect.objectContaining({
        reasons: ['bunny_failed'],
        sends: 0,
        sent: false,
      }),
    ]);
  });

  it('a video no story file names, and statuses we don’t act on, are acknowledged and dropped', async () => {
    const { video } = await videoDraft();
    const stranger = randomUUID();

    expect(await notice(stranger, 3)).toBe(200);
    expect(await notice(video, 4)).toBe(200);

    expect(await jobs(stranger)).toEqual([]);
    expect(await jobs(video)).toEqual([]);
    expect(queue.sent).toEqual([]);
  });

  // SurrealDB 3 refuses ORDER BY a field the query doesn't select, so a submit's send failed
  // (media_job.send_failed: ValidationError, dev, 30 Nov 2026) and the job waited.
  it('a story’s open jobs not yet sent are sent in order on its submit, and recorded (REQ-SHR-012)', async () => {
    const { story, video } = await videoDraft();
    queue.failing = true;
    expect(await notice(video, 3)).toBe(503);
    queue.failing = false;

    await sendStoryJobs(apiUser, queue, story);

    const [job] = await jobs(video);
    expect(job).toMatchObject({ sends: 1, sent: true });
    expect(queue.sent).toEqual([
      {
        job: expect.objectContaining({
          jobId: job['id'],
          kind: 'check',
          videoId: video,
        }),
        orderingKey: story,
      },
    ]);
  });

  it('takes more notices from one address than any other limit of api-user allows, each checked over the exact bytes Bunny signed (REQ-LIM-018)', async () => {
    const send = (body: string, signedBody = body) =>
      fetch(`${url}/v1/webhooks/bunny`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.90',
          'x-bunnystream-signature': createHmac('sha256', KEY)
            .update(signedBody)
            .digest('hex'),
          'x-bunnystream-signature-version': 'v1',
          'x-bunnystream-signature-algorithm': 'hmac-sha256',
        },
        body,
      });
    // Spaced out as no JSON serialiser would write it: only the bytes sent match the signature.
    const body = (i: number) =>
      `{ "VideoLibraryId": ${LIBRARY},  "VideoGuid": "${randomUUID()}", "Status": 3, "EventId": "evt_many_${i}" }`;
    // More than any of api-user's other limits allows an address in a minute (120 reads), well
    // under the webhooks' 600 (the limit itself: rate-limits.int-spec.ts).
    for (let i = 0; i < 150; i++) {
      const res = await send(body(i));
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    // Bytes other than the signed ones are refused.
    const sent = body(150);
    expect((await send(sent, sent.replace('  ', ' '))).status).toBe(401);
  });

  describe('a new upload for the same file (status 7)', () => {
    const UPLOADED = 7;
    const OLD_WORDS = [{ startMs: 0, text: 'The lighthouse was dark.' }];
    const NEW_WORDS = [{ startMs: 0, text: 'The harbour was bright.' }];
    const vtt = (text: string) =>
      `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n${text}\n`;
    const now = () => new Date().toISOString();
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const uploaded = (video: string, at: string) =>
      notice(video, UPLOADED, undefined, at);

    const file = async (video: string) =>
      (
        await rows(
          migrator,
          `SELECT (IF transcript != NONE { transcript.text }) AS words, captions.vtt AS vtt
             FROM ONLY type::record('storyFile', $video)`,
          { video },
        )
      )[0];
    const transcribeJobs = (video: string) =>
      rows(
        migrator,
        `SELECT <string> record::id(id) AS id, reasons, sentAt != NONE AS sent,
           outcome ?? null AS outcome, queuedAt
         FROM mediaJob WHERE file = type::record('storyFile', $video) AND kind = 'transcribe'
         ORDER BY queuedAt`,
        { video },
      );
    /** The stories search finds by `word`. */
    const found = (word: string) =>
      rows<string>(
        migrator,
        `SELECT VALUE <string> record::id(story) FROM storySearch
         WHERE string::contains(searchText, $word)`,
        { word },
      );
    /** The writer's applied check of the file: ready, with checkedAt moved. */
    const checkedReady = (video: string) =>
      rows(
        workflow,
        `UPDATE type::record('storyFile', $video) SET processing = 'ready', width = 1080,
           height = 1920, lengthSeconds = 60, thumbnailPath = $video + '/thumbnail.jpg', checkedAt = time::now() RETURN NONE`,
        { video },
      );
    /** The worker's words for the file's open transcribe job, as the writer saves them. */
    const transcribed = (video: string, words: typeof OLD_WORDS) =>
      rows(
        workflow,
        `BEGIN; UPDATE type::record('storyFile', $video) SET transcript = $words,
             captions = { language: 'en', vtt: $vtt } RETURN NONE;
           UPDATE mediaJob SET doneAt = time::now(), outcome = 'applied'
             WHERE file = type::record('storyFile', $video) AND kind = 'transcribe'
               AND doneAt = NONE RETURN NONE; COMMIT;`,
        { video, words, vtt: vtt(words[0].text) },
      );
    /** A story waiting for review whose first upload is ready, its transcribe job open. */
    const waiting = async () => {
      const s = await videoDraft();
      await submit(await t.person('user_pat'), s.story);
      await checkedReady(s.video);
      await processed(workflow, s.story, { transcribed: false });
      // `processed` ended every open job: the transcribe job is opened again by the next check.
      await checkedReady(s.video);
      queue.sent.length = 0;
      return s;
    };
    const withWords = async () => {
      const s = await waiting();
      await transcribed(s.video, OLD_WORDS);
      return s;
    };

    it('takes a published story’s old words off its page, search and Bunny, and opens one transcribe job, sent once the new file is checked (REQ-TRN-027)', async () => {
      const { story, video } = await withWords();
      await loadApproval(migrator, story);
      captions.has.set(video, ['en']);
      expect(await found('lighthouse')).toContain(story);

      expect(await uploaded(video, now())).toBe(200);

      expect(await file(video)).toEqual({ words: undefined, vtt: undefined });
      expect(await found('lighthouse')).not.toContain(story);
      expect(captions.has.get(video)).toEqual([]);
      expect(await statusOf(migrator, story)).toBe('approved');
      expect((await transcribeJobs(video)).at(-1)).toMatchObject({
        reasons: ['bunny_uploaded'],
        sent: false,
        outcome: null,
      });
      // Bunny is still encoding: the worker would only be refused.
      expect(queue.sent).toEqual([]);
    });

    it('the same notice again, or an earlier one arriving late, never takes the new words away (REQ-TRN-028)', async () => {
      const { video } = await withWords();
      const second = now();
      await uploaded(video, second);
      // Repeated before its words are in: still the one open job.
      const open = (await transcribeJobs(video)).at(-1);
      await uploaded(video, second);
      expect((await transcribeJobs(video)).at(-1)).toEqual(open);
      await transcribed(video, NEW_WORDS);
      const jobsBefore = await transcribeJobs(video);

      expect(await uploaded(video, second)).toBe(200);
      expect(await uploaded(video, ago(3 * 3600_000))).toBe(200);

      expect(await file(video)).toEqual({
        words: ['The harbour was bright.'],
        vtt: vtt('The harbour was bright.'),
      });
      expect(await transcribeJobs(video)).toEqual(jobsBefore);
      expect(queue.sent).toEqual([]);
    });

    it('an upload seconds after another whose notice came late gets its own words (REQ-TRN-027)', async () => {
      const { video } = await withWords();
      await uploaded(video, ago(4000));
      const first = (await transcribeJobs(video)).at(-1);
      await transcribed(video, NEW_WORDS);

      await uploaded(video, now());

      expect(await file(video)).toEqual({ words: undefined, vtt: undefined });
      const jobs = await transcribeJobs(video);
      expect(jobs.at(-1)).toMatchObject({
        reasons: ['bunny_uploaded'],
        outcome: null,
      });
      expect(jobs.at(-1)?.['id']).not.toBe(first?.['id']);
    });

    it('the first upload’s own notice opens nothing, on time or late (REQ-TRN-028)', async () => {
      const drafted = await videoDraft();
      expect(await uploaded(drafted.video, now())).toBe(200);
      expect(await transcribeJobs(drafted.video)).toEqual([]);

      const late = await withWords();
      const before = await transcribeJobs(late.video);
      expect(await uploaded(late.video, ago(60_000))).toBe(200);
      expect((await file(late.video))?.['words']).toEqual([
        'The lighthouse was dark.',
      ]);
      expect(await transcribeJobs(late.video)).toEqual(before);
      expect(queue.sent).toEqual([]);
    });

    it('a first upload still being transcribed: its job ends and one for the new upload opens (REQ-TRN-027)', async () => {
      const { video } = await waiting();
      const first = (await transcribeJobs(video)).at(-1);
      expect(first).toMatchObject({ outcome: null });

      await uploaded(video, now());

      const jobs = await transcribeJobs(video);
      expect(jobs.find((j) => j['id'] === first?.['id'])).toMatchObject({
        outcome: 'stale',
      });
      expect(jobs.filter((j) => j['outcome'] === null)).toEqual([
        expect.objectContaining({ reasons: ['bunny_uploaded'], sent: false }),
      ]);
    });

    it('the "finished" notice handled first: the job is sent at once; when the queue fails, the old captions still go and the retry sends it (REQ-TRN-027, REQ-TRN-022)', async () => {
      const { story, video } = await withWords();
      await loadApproval(migrator, story);
      captions.has.set(video, ['en']);
      const at = now();
      await checkedReady(video);
      queue.failing = true;
      expect(await uploaded(video, at)).toBe(503);
      // Anyone with the video's id can read a caption file there: the old one never waits.
      expect(captions.has.get(video)).toEqual([]);
      // The words are gone and the job is written: Bunny's retry sends that same job.
      queue.failing = false;
      expect(await uploaded(video, at)).toBe(200);

      const open = (await transcribeJobs(video)).filter(
        (j) => j['outcome'] === null,
      );
      expect(open).toEqual([expect.objectContaining({ sent: true })]);
      expect(queue.sent).toEqual([
        {
          job: expect.objectContaining({
            jobId: open[0]['id'],
            kind: 'transcribe',
            videoId: video,
          }),
          orderingKey: story,
        },
      ]);
    });

    it.each(['editing', 'hidden', 'pending'])(
      'a story that is %s: the old words go and a transcribe job is open, so it is never left without one (REQ-TRN-027)',
      async (status) => {
        const { story, video } = await withWords();
        if (status === 'editing') await edit(await t.person('user_pat'), story);
        if (status === 'hidden') {
          await loadApproval(migrator, story);
          await step(await t.service('api_admin'), story, 'hiddenByModerator');
        }
        expect(await statusOf(migrator, story)).toBe(status);

        expect(await uploaded(video, now())).toBe(200);

        expect((await file(video))?.['words']).toBeUndefined();
        expect((await transcribeJobs(video)).at(-1)).toMatchObject({
          reasons: ['bunny_uploaded'],
          outcome: null,
        });
      },
    );

    it('a file its story no longer uses, and a notice with no time, change nothing (REQ-TRN-028)', async () => {
      const { story, video } = await withWords();
      expect(await notice(video, UPLOADED, undefined, 'yesterday')).toBe(200);
      expect((await file(video))?.['words']).toEqual([
        'The lighthouse was dark.',
      ]);

      const pat = await t.person('user_pat');
      await edit(pat, story);
      const [version] = await rows<number>(
        migrator,
        `SELECT VALUE version FROM ONLY type::record('story', $story)`,
        { story },
      );
      const other = randomUUID();
      expect(
        await grantUpload(apiUser, {
          video: other,
          story,
          person: 'pat',
          version,
        }),
      ).toMatchObject({ ok: true });
      const before = await transcribeJobs(video);
      expect(await uploaded(video, now())).toBe(200);
      expect(await transcribeJobs(video)).toEqual(before);
    });

    it('an audio story: a new upload for the recording, once its picture video is made, leaves the words of what the story plays (REQ-TRN-027)', async () => {
      const story = `wh_${++n}`;
      const audio = randomUUID();
      const made = randomUUID();
      const pat = await t.person('user_pat');
      await draft(pat, story, { primaryFormat: 'audio', body: undefined });
      expect(
        await grantUpload(apiUser, {
          video: audio,
          story,
          person: 'pat',
          version: 1,
          format: 'audio',
        }),
      ).toMatchObject({ ok: true });
      await submit(pat, story);
      // As the writer does when the worker has made the picture video (render.ts RENDERED_SQL).
      await rows(
        workflow,
        `LET $f = (SELECT story, person FROM ONLY type::record('storyFile', $audio));
         CREATE type::record('storyFile', $made) CONTENT { story: $f.story, person: $f.person,
           format: 'audio', contentType: 'video/mp4', sizeBytes: 1000,
           storyVersion: $f.story.version, renderOf: type::record('storyFile', $audio) } RETURN NONE;
         UPDATE $f.story SET mediaFile = type::record('storyFile', $made) RETURN NONE;`,
        { audio, made },
      );
      await checkedReady(made);
      await transcribed(made, OLD_WORDS);

      expect(await uploaded(audio, now())).toBe(200);

      expect((await file(made))?.['words']).toEqual([
        'The lighthouse was dark.',
      ]);
      expect(await transcribeJobs(audio)).toEqual([]);

      // Were the picture video itself uploaded again, it is the file the story plays.
      expect(await uploaded(made, now())).toBe(200);
      expect((await file(made))?.['words']).toBeUndefined();
    });
  });
});
