import { randomUUID } from 'node:crypto';
import {
  agreeAll,
  createPeople,
  draft,
  failQueries,
  grantUpload,
  loadApproval,
  rows,
  statusOf,
  submit,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SURREAL } from '@heisreal/database';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import {
  BUNNY_CAPTIONS,
  BunnyCaptionsApi,
} from '@heisreal/story-cards/captions';
import { BunnyLibrary, WRITER_BUNNY } from '../src/app/bunny';
import { renderedJob } from '../src/app/render';
import {
  MEDIA_QUEUE,
  type MediaJobMessage,
  type MediaQueue,
} from '../src/app/media-queue';

const LIBRARY = '424242';
const LIBRARY_KEY = 'library-key-for-tests';
const SOUND_HOST = 'sound.example.b-cdn.net';

/**
 * Bunny's caption calls as the writer makes them, in memory: what each video has now (read
 * through Bunny's GET video), every upload and every delete; `refuse` answers 500 to all.
 */
class FakeStream {
  captions: {
    video: string;
    srclang: string;
    label: string;
    vtt: string;
  }[] = [];
  deleted: { video: string; srclang: string }[] = [];
  readonly has = new Map<string, Set<string>>();
  refuse = false;
  /** GET video answers captions we can't read. */
  unreadable = false;

  /** The languages Bunny has on `video` now. */
  on = (video: string) => [...(this.has.get(video) ?? [])].sort();

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (headers.get('AccessKey') !== LIBRARY_KEY) return json(401, {});
    if (this.refuse) return json(500, {});
    const [, video, action, lang] = url.pathname
      .replace(`/library/${LIBRARY}/videos`, '')
      .split('/');
    const method = init?.method ?? 'GET';
    const langs = this.has.get(video) ?? new Set<string>();
    this.has.set(video, langs);
    if (method === 'GET' && action === undefined) {
      return json(200, {
        guid: video,
        captions: this.unreadable
          ? 'unreadable'
          : [...langs].map((l) => ({ srclang: l, label: l })),
      });
    }
    if (method === 'POST' && action === 'captions') {
      const body = JSON.parse(String(init?.body)) as {
        srclang: string;
        label: string;
        captionsFile: string;
      };
      expect(body.srclang).toBe(lang);
      this.captions.push({
        video,
        srclang: body.srclang,
        label: body.label,
        vtt: Buffer.from(body.captionsFile, 'base64').toString('utf8'),
      });
      langs.add(lang);
      return json(200, { success: true });
    }
    if (method === 'DELETE' && action === 'captions') {
      this.deleted.push({ video, srclang: lang });
      langs.delete(lang);
      return json(200, { success: true });
    }
    return json(404, {});
  };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const PARAGRAPHS = [
  { startMs: 0, text: 'I grew up by the sea.' },
  { startMs: 2250, text: 'Then everything changed.' },
];
const CAPTIONS =
  'WEBVTT\n\n00:00:00.000 --> 00:00:01.900\num, I grew up by the sea.\n\n' +
  '00:00:02.250 --> 00:00:04.000\nThen everything changed.\n';

/**
 * Transcribe jobs through the result writer against a real SurrealDB (TC1 to TC5): opened and
 * sent once a story sent for review has its file ready, the sound read through the same
 * 2-minute links as a render's, the captions put on the video at Bunny and the transcript on
 * the file's row, with the job's end.
 */
describe('result writer: transcripts and captions', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let workflow: Surreal;
  let pat: Surreal;
  let stream: FakeStream;
  let app: INestApplication;
  let url: string;
  let n = 0;
  const published: MediaJobMessage[] = [];
  const queue: MediaQueue = {
    publish: async (job) => {
      published.push(job);
    },
  };

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const versionOf = async (story: string) =>
    (
      await rows<number>(
        migrator,
        `SELECT VALUE version FROM ONLY type::record('story', $story)`,
        { story },
      )
    )[0];
  const upload = async (story: string, format: 'video' | 'audio' = 'video') => {
    const video = randomUUID();
    expect(
      await grantUpload(apiUser, {
        video,
        story,
        person: 'pat',
        version: await versionOf(story),
        format,
      }),
    ).toMatchObject({ ok: true });
    return video;
  };
  const newStory = async (format: 'video' | 'audio' = 'video') => {
    const story = `trw_${++n}`;
    await draft(pat, story, { primaryFormat: format, body: undefined });
    return story;
  };
  const check = async (video: string) =>
    (
      await rows<{ job: string }>(
        apiUser,
        `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
        { video },
      )
    )[0].job;
  const ready = (story: string, video: string) => ({
    videoId: video,
    outcome: 'ready',
    title: story,
    width: 1080,
    height: 1920,
    lengthSeconds: 60,
    thumbnailFileName: 'thumbnail.jpg',
  });
  /** The worker's answer to a new check of `video`: Bunny has it ready. */
  const answerReady = async (story: string, video: string) =>
    post(`/v1/media-jobs/${await check(video)}/answer`, ready(story, video));
  const transcribeJob = async (video: string) =>
    (
      await rows<{ id: string; outcome: string | null; failures: number }>(
        migrator,
        `SELECT <string> record::id(id) AS id, outcome ?? null AS outcome, failures FROM mediaJob
         WHERE file = type::record('storyFile', $video) AND kind = 'transcribe'`,
        { video },
      )
    )[0];
  const transcriptOf = async (video: string) =>
    (
      await rows(
        migrator,
        `SELECT transcript FROM ONLY type::record('storyFile', $video)`,
        { video },
      )
    )[0]?.['transcript'];
  const captionsOf = async (video: string) =>
    (
      await rows(
        migrator,
        `SELECT captions FROM ONLY type::record('storyFile', $video)`,
        { video },
      )
    )[0]?.['captions'];
  /** A video story sent for review whose file Bunny has ready: its open transcribe job's id. */
  const sentAndReady = async () => {
    const story = await newStory();
    const video = await upload(story);
    await submit(pat, story);
    await answerReady(story, video);
    const job = await transcribeJob(video);
    return { story, video, job: job.id };
  };
  const answer = (video: string, extra: Record<string, unknown> = {}) => ({
    videoId: video,
    language: 'en',
    paragraphs: PARAGRAPHS,
    captions: CAPTIONS,
    ...extra,
  });

  // Every log line (the captions' ERROR line above all), kept here instead of stdout.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines: Record<string, any>[] = [];
  const sink: LogSink = { write: (_severity, entry) => lines.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  beforeAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    workflow = await t.service('workflow');
    await createPeople(t, { pat: 'user_pat' });
    await trustSubmitters(t, 'pat');
    await rows(
      migrator,
      `UPDATE submitterLimits:pat SET openDraftsMax = 100, uploadRequestsPerHour = 100,
         uploadsPer7Days = 100`,
    );
    pat = await t.person('user_pat');
    await agreeAll(pat);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(workflow)
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .overrideProvider(WRITER_BUNNY)
      .useFactory({
        factory: () =>
          new BunnyLibrary(
            {
              libraryId: LIBRARY,
              imagesCdnHost: 'images.example.b-cdn.net',
              soundCdnHost: SOUND_HOST,
              libraryKey: async () => LIBRARY_KEY,
              imagesTokenKey: async () => 'images-key',
              soundTokenKey: async () => 'sound-key',
            },
            (input, init) => stream.fetch(input, init),
          ),
      })
      .overrideProvider(BUNNY_CAPTIONS)
      .useFactory({
        factory: () =>
          new BunnyCaptionsApi(
            LIBRARY,
            async () => LIBRARY_KEY,
            (input, init) => stream.fetch(input, init),
          ),
      })
      .overrideProvider(MEDIA_QUEUE)
      .useValue(queue)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0);
    url = await app.getUrl();
  });
  beforeEach(() => {
    stream = new FakeStream();
    published.length = 0;
    lines.length = 0;
  });
  afterAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    await app?.close();
    await t?.close();
  });

  describe('the job', () => {
    it('is sent once a story sent for review has its video ready, never for a draft (REQ-TRN-010)', async () => {
      const story = await newStory();
      const video = await upload(story);
      // Bunny finished while it was a draft: only its check.
      expect(await answerReady(story, video)).toEqual({
        status: 200,
        body: { outcome: 'applied' },
      });
      expect(await transcribeJob(video)).toBeUndefined();
      expect(published).toEqual([]);

      await submit(pat, story);
      expect(await answerReady(story, video)).toEqual({
        status: 200,
        body: { outcome: 'applied' },
      });
      const job = await transcribeJob(video);
      expect(published).toEqual([
        { jobId: job.id, kind: 'transcribe', videoId: video },
      ]);
      // Another check while it is open sends nothing new.
      published.length = 0;
      await answerReady(story, video);
      expect(published).toEqual([]);
    });

    it('of an audio story is of its picture video, the file the story plays (REQ-TRN-010)', async () => {
      const story = await newStory('audio');
      const audio = await upload(story, 'audio');
      await submit(pat, story);
      // The audio upload is found ready: it isn't ready itself, its picture video is made next.
      await answerReady(story, audio);
      expect(await transcribeJob(audio)).toBeUndefined();
      const render = published.find((m) => m.kind === 'render');
      expect(render).toBeDefined();
      // The worker made the picture video (its pass named it) and said so.
      const made = randomUUID();
      await rows(
        migrator,
        `UPDATE type::record('mediaJob', $job) SET madeFile = type::record('storyFile', $made)`,
        { job: render?.jobId, made },
      );
      expect(
        await renderedJob(workflow, render?.jobId as string, audio, {
          renderVideoId: made,
          picture: null,
          sizeBytes: 1000,
        }),
      ).toMatchObject({ outcome: 'applied' });
      await answerReady(story, made);
      expect(await transcribeJob(made)).toMatchObject({ outcome: null });
    });
  });

  describe('a new upload for the same file', () => {
    const NEW_PARAGRAPHS = [{ startMs: 0, text: 'The second recording.' }];
    const NEW_CAPTIONS =
      'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nThe second recording.\n';
    /** api-user's write on Bunny's notice that an upload finished at `at`. */
    const newUpload = async (video: string, at = new Date()) =>
      (
        await rows<{ redone: boolean; job?: { job: string } }>(
          apiUser,
          `RETURN fn::media::new_upload(type::record('storyFile', $video), <datetime> $at)`,
          { video, at: at.toISOString() },
        )
      )[0];
    const openJobs = (video: string) =>
      rows<string>(
        migrator,
        `SELECT VALUE <string> record::id(id) FROM mediaJob
         WHERE file = type::record('storyFile', $video) AND kind = 'transcribe' AND doneAt = NONE`,
        { video },
      );
    const newWords = (video: string) =>
      answer(video, { paragraphs: NEW_PARAGRAPHS, captions: NEW_CAPTIONS });

    it('words of the first upload that arrive after it are never saved; the new file is transcribed once (REQ-TRN-026)', async () => {
      const { story, video, job } = await sentAndReady();
      published.length = 0;
      await newUpload(video);

      // The first upload's transcription finishes late, and asks for its sound late.
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'stale' } });
      expect(
        await post(`/v1/media-jobs/${job}/sound-link`, {
          videoId: video,
          height: 240,
        }),
      ).toEqual({ status: 200, body: { outcome: 'stale' } });
      expect(await transcriptOf(video)).toBeUndefined();
      expect(await captionsOf(video)).toBeUndefined();

      // "Finished": its check sends the one open job, once.
      await answerReady(story, video);
      await answerReady(story, video);
      const [open, ...more] = await openJobs(video);
      expect(more).toEqual([]);
      expect(published).toEqual([
        { jobId: open, kind: 'transcribe', videoId: video },
      ]);
      expect(
        await post(`/v1/media-jobs/${open}/transcript`, newWords(video)),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      expect(await transcriptOf(video)).toEqual(NEW_PARAGRAPHS);
      expect(await captionsOf(video)).toEqual({
        language: 'en',
        vtt: NEW_CAPTIONS,
      });
    });

    it('a published story’s file is transcribed again too, and its new captions go to Bunny (REQ-TRN-026, REQ-TRN-022)', async () => {
      const { story, video, job } = await sentAndReady();
      await post(`/v1/media-jobs/${job}/transcript`, answer(video));
      await loadApproval(migrator, story);
      published.length = 0;
      expect(await newUpload(video)).toMatchObject({ redone: true });

      await answerReady(story, video);

      const [open] = await openJobs(video);
      expect(published).toEqual([
        { jobId: open, kind: 'transcribe', videoId: video },
      ]);
      await post(`/v1/media-jobs/${open}/transcript`, newWords(video));
      expect(await transcriptOf(video)).toEqual(NEW_PARAGRAPHS);
      expect(stream.captions).toEqual([
        { video, srclang: 'en', label: 'English', vtt: NEW_CAPTIONS },
      ]);
    });

    it('the same file checked again with no upload keeps its words (REQ-TRN-026)', async () => {
      const { story, video, job } = await sentAndReady();
      await post(`/v1/media-jobs/${job}/transcript`, answer(video));
      published.length = 0;
      await answerReady(story, video);
      expect(await transcriptOf(video)).toEqual(PARAGRAPHS);
      expect(await openJobs(video)).toEqual([]);
      expect(published).toEqual([]);
    });

    it('an answer found while Bunny still encodes the new upload leaves the job waiting, and the next "finished" sends it (REQ-TRN-026)', async () => {
      const { story, video, job } = await sentAndReady();
      await post(`/v1/media-jobs/${job}/transcript`, answer(video));
      published.length = 0;
      const at = new Date();
      await newUpload(video, at);
      await post(`/v1/media-jobs/${await check(video)}/answer`, {
        videoId: video,
        outcome: 'encoding',
      });
      // Bunny repeats the notice meanwhile: still nothing to send.
      expect((await newUpload(video, at)).job ?? undefined).toBeUndefined();
      expect(published).toEqual([]);
      await answerReady(story, video);
      expect(published).toEqual([
        {
          jobId: (await openJobs(video))[0],
          kind: 'transcribe',
          videoId: video,
        },
      ]);
    });

    it('a second new upload moments after the first still takes the first one’s words away and opens its own job; a repeat of its notice changes nothing (REQ-TRN-026, REQ-TRN-027)', async () => {
      const { video, job } = await sentAndReady();
      await post(`/v1/media-jobs/${job}/transcript`, answer(video));
      expect(await newUpload(video)).toMatchObject({ redone: true });
      const [first] = await openJobs(video);
      // The first new upload is transcribed before the second finishes.
      expect(
        await post(`/v1/media-jobs/${first}/transcript`, newWords(video)),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      const [queuedAt] = await rows<string>(
        migrator,
        `SELECT VALUE <string> queuedAt FROM ONLY type::record('mediaJob', $first)`,
        { first },
      );
      // The second finishes just after the first one's job was written, well inside 5 seconds.
      while (Date.now() <= Date.parse(queuedAt)) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      const second = new Date();

      expect(await newUpload(video, second)).toMatchObject({ redone: true });
      expect(await transcriptOf(video)).toBeUndefined();
      expect(await captionsOf(video)).toBeUndefined();
      const open = await openJobs(video);
      expect(open).toHaveLength(1);
      expect(open[0]).not.toBe(first);

      // Bunny delivers the second notice again.
      expect(await newUpload(video, second)).toMatchObject({ redone: false });
      expect(await openJobs(video)).toEqual(open);
    });

    it('a story whose file gave up on our side past the retries still gets one open transcribe job for a new upload (REQ-TRN-026)', async () => {
      const housekeeping = await t.service('housekeeping');
      const { video, job } = await sentAndReady();
      const giveUpChecks = async () => {
        const ids = await rows<string>(
          migrator,
          `SELECT VALUE <string> record::id(id) FROM mediaJob
           WHERE file = type::record('storyFile', $video) AND kind = 'check' AND doneAt = NONE`,
          { video },
        );
        for (const id of ids) {
          await rows(
            workflow,
            `UPDATE type::record('mediaJob', $id) SET outcome = 'gave_up', doneAt = time::now(),
               errorType = 'other'`,
            { id },
          );
        }
      };
      for (let night = 1; night <= 4; night++) {
        await rows(
          housekeeping,
          `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'resent')`,
          { video },
        );
        await giveUpChecks();
      }
      // The cap is reached: no new check opens.
      expect(
        (
          await rows(
            apiUser,
            `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
            { video },
          )
        )[0],
      ).toBeUndefined();

      expect(await newUpload(video)).toMatchObject({ redone: true });

      const open = await openJobs(video);
      expect(open).toHaveLength(1);
      expect(open[0]).not.toBe(job);
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'stale' } });
      expect(await transcriptOf(video)).toBeUndefined();
    });
  });

  describe('the routes the worker calls', () => {
    it('sound-link → a 2-minute link with no pass; transcript of a story waiting for review → transcript and captions on the file, nothing at Bunny, the job applied (REQ-TRN-007, REQ-TRN-013)', async () => {
      const { video, job } = await sentAndReady();
      const link = await post(`/v1/media-jobs/${job}/sound-link`, {
        videoId: video,
        height: 240,
      });
      expect(link).toMatchObject({ status: 200, body: { outcome: 'sound' } });
      const u = new URL(link.body.url as string);
      expect(`${u.host}${u.pathname}`).toBe(
        `${SOUND_HOST}/${video}/play_240p.mp4`,
      );

      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      // TC13: anyone with the video id could read a caption file at Bunny, so it goes there
      // only while the story is published. Every word stays in the captions on the file's row.
      expect(stream.captions).toEqual([]);
      expect(await transcriptOf(video)).toEqual(PARAGRAPHS);
      expect(await captionsOf(video)).toEqual({
        language: 'en',
        vtt: CAPTIONS,
      });
      expect(await transcribeJob(video)).toMatchObject({ outcome: 'applied' });

      // The same answer again (a redelivery): its outcome, nothing sent to Bunny.
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      expect(stream.captions).toEqual([]);
    });

    it.each([
      ['no paragraphs', { paragraphs: [] }],
      [
        'a paragraph with a time in its text’s place',
        { paragraphs: [{ startMs: 0, text: 'A.', at: '0:00' }] },
      ],
      ['a fractional start', { paragraphs: [{ startMs: 1.5, text: 'A.' }] }],
      [
        'starts out of order',
        {
          paragraphs: [
            { startMs: 9, text: 'B.' },
            { startMs: 1, text: 'A.' },
          ],
        },
      ],
      ['text over two lines', { paragraphs: [{ startMs: 0, text: 'A.\nB.' }] }],
      ['no language', { language: 'English' }],
      ['captions that aren’t WebVTT', { captions: '1\n00:00:00,000 --> …' }],
    ])(
      'refuses %s (400), writing nothing and sending nothing to Bunny (REQ-TRN-007)',
      async (_, wrong) => {
        const { video, job } = await sentAndReady();
        expect(
          await post(`/v1/media-jobs/${job}/transcript`, answer(video, wrong)),
        ).toMatchObject({
          status: 400,
          body: expect.objectContaining({ code: 'validation_failed' }),
        });
        expect(stream.captions).toEqual([]);
        expect(await transcriptOf(video)).toBeUndefined();
        expect(await transcribeJob(video)).toMatchObject({
          outcome: null,
          failures: 0,
        });
      },
    );

    it('a file the story no longer uses: gone, no captions and no transcript (REQ-TRN-010)', async () => {
      const { story, video, job } = await sentAndReady();
      // The person takes it back to edit and uploads another video.
      await rows(
        pat,
        `CREATE type::record('storyStatusLog', rand::ulid()) CONTENT {
           story: type::record('story', $story), action: 'editStarted' }`,
        { story },
      );
      await upload(story);
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'gone' } });
      expect(stream.captions).toEqual([]);
      expect(await transcriptOf(video)).toBeUndefined();
    });

    it('a transcript that arrives after its story is deleted is refused as a job that is gone, and stored nowhere (REQ-DAT-046)', async () => {
      const { story, video, job } = await sentAndReady();
      await rows(migrator, `DELETE type::record('story', $story)`, { story });
      expect(
        (await post(`/v1/media-jobs/${job}/transcript`, answer(video))).status,
      ).toBe(404);
      expect(await transcriptOf(video)).toBeUndefined();
      expect(await transcribeJob(video)).toBeUndefined();
    });

    it('a transcript that arrives after approval puts its captions at Bunny at once, deleting any other language there (REQ-TRN-015, REQ-TRN-022)', async () => {
      const { story, video, job } = await sentAndReady();
      // TC7: approved before its transcript. An earlier transcript left German captions.
      await loadApproval(migrator, story);
      expect(await statusOf(migrator, story)).toBe('approved');
      stream.has.set(video, new Set(['de']));
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      expect(stream.captions).toEqual([
        { video, srclang: 'en', label: 'English', vtt: CAPTIONS },
      ]);
      expect(stream.deleted).toEqual([{ video, srclang: 'de' }]);
      expect(stream.on(video)).toEqual(['en']);
      // Timed for the owner (TC13): the upload's time on the job's line.
      const timed = lines.find((l) => l['captions']?.video_id === video);
      expect(timed?.['captions']).toMatchObject({
        reason: 'transcript',
        want: 'published',
        uploaded: 'en',
        deleted: ['de'],
        outcome: 'ok',
        duration_ms: expect.any(Number),
        upload_ms: expect.any(Number),
      });
    });

    it('Bunny failing never fails the job: transcript and captions kept, one ERROR line for the nightly run (REQ-TRN-023)', async () => {
      const { story, video, job } = await sentAndReady();
      await loadApproval(migrator, story);
      stream.refuse = true;
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      expect(await transcriptOf(video)).toEqual(PARAGRAPHS);
      expect(await captionsOf(video)).toEqual({
        language: 'en',
        vtt: CAPTIONS,
      });
      expect(await transcribeJob(video)).toMatchObject({
        outcome: 'applied',
        failures: 0,
      });
      // A 500 can pass: tried three times in all (the retries rule), then the shared ERROR line.
      expect(lines.filter((l) => l['event'] === 'retry_limit')).toEqual([
        expect.objectContaining({
          severity: 'ERROR',
          retry: {
            what: 'captions_at_bunny',
            id: video,
            tries: 3,
            then: 'nightly_cleanup',
          },
        }),
      ]);
    });

    it('a media answer that takes a published story off the site deletes its captions at Bunny; the same file ready again puts them back (REQ-TRN-022)', async () => {
      const { story, video, job } = await sentAndReady();
      await post(`/v1/media-jobs/${job}/transcript`, answer(video));
      await loadApproval(migrator, story);
      stream.has.set(video, new Set(['en']));
      // Bunny is encoding the video again: the site hides the story (hiddenBySystem).
      expect(
        await post(`/v1/media-jobs/${await check(video)}/answer`, {
          videoId: video,
          outcome: 'encoding',
        }),
      ).toEqual({ status: 200, body: { outcome: 'applied' } });
      expect(await statusOf(migrator, story)).toBe('hidden');
      expect(stream.deleted).toEqual([{ video, srclang: 'en' }]);
      expect(stream.on(video)).toEqual([]);
      // Ready again: the site shows it again (shownBySystem), and the captions go back.
      await answerReady(story, video);
      expect(await statusOf(migrator, story)).toBe('approved');
      expect(stream.on(video)).toEqual(['en']);
    });

    it('captions Bunny lists unreadably, or under another kind of language tag, are never taken for none (REQ-TRN-022, REQ-TRN-023)', async () => {
      const odd = await sentAndReady();
      stream.has.set(odd.video, new Set(['en-auto']));
      await post(`/v1/media-jobs/${odd.job}/transcript`, answer(odd.video));
      expect(stream.on(odd.video)).toEqual([]);
      const bad = await sentAndReady();
      stream.unreadable = true;
      await post(`/v1/media-jobs/${bad.job}/transcript`, answer(bad.video));
      expect(lines.filter((l) => l['event'] === 'retry_limit')).toMatchObject([
        { severity: 'ERROR', retry: { id: bad.video } },
      ]);
    });

    it.each([
      // The whole story unreadable, then only the read of what Bunny should have.
      ['before or after it', 'AS published'],
      ['once it is known to be hidden', 'LET $f = IF $s.mediaFile != NONE'],
    ])(
      'a media answer whose story can’t be read %s deletes its captions, with one ERROR line (REQ-TRN-022, REQ-TRN-023)',
      async (_when, unread) => {
        const { story, video, job } = await sentAndReady();
        await post(`/v1/media-jobs/${job}/transcript`, answer(video));
        await loadApproval(migrator, story);
        stream.has.set(video, new Set(['en']));
        const id = await check(video);
        const restore = failQueries(workflow, unread);
        try {
          expect(
            await post(`/v1/media-jobs/${id}/answer`, {
              videoId: video,
              outcome: 'encoding',
            }),
          ).toEqual({ status: 200, body: { outcome: 'applied' } });
        } finally {
          restore();
        }
        expect(await statusOf(migrator, story)).toBe('hidden');
        expect(stream.on(video)).toEqual([]);
        expect(
          lines.find((l) => l['captions']?.reason === 'media_job')?.[
            'captions'
          ],
        ).toMatchObject({
          deleted: ['en'],
          outcome: 'failed',
          failure_code: 'db_unavailable',
        });
        expect(lines.filter((l) => l['event'] === 'retry_limit')).toMatchObject(
          [
            {
              severity: 'ERROR',
              retry: { what: 'captions_at_bunny', id: video },
            },
          ],
        );
      },
    );

    it('a media answer that leaves the story published keeps its captions when the read after it fails (REQ-TRN-022, REQ-TRN-023)', async () => {
      const { story, video, job } = await sentAndReady();
      await post(`/v1/media-jobs/${job}/transcript`, answer(video));
      await loadApproval(migrator, story);
      stream.has.set(video, new Set(['en']));
      const restore = failQueries(workflow, 'LET $f = IF $s.mediaFile != NONE');
      try {
        await answerReady(story, video);
      } finally {
        restore();
      }
      expect(await statusOf(migrator, story)).toBe('approved');
      expect(stream.on(video)).toEqual(['en']);
      expect(lines.filter((l) => l['event'] === 'retry_limit')).toHaveLength(1);
    });

    it('only for a transcribe job: a check’s id is refused (400)', async () => {
      const story = await newStory();
      const video = await upload(story);
      const job = await check(video);
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toMatchObject({ status: 400 });
      expect(stream.captions).toEqual([]);
    });
  });
});
