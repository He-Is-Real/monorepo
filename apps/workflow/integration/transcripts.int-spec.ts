import { randomUUID } from 'node:crypto';
import {
  agreeAll,
  createPeople,
  draft,
  grantUpload,
  rows,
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

/** Bunny's "add caption" calls as the writer makes them, in memory; `refuse` answers 500. */
class FakeStream {
  captions: {
    video: string;
    srclang: string;
    label: string;
    vtt: string;
  }[] = [];
  refuse = false;

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (headers.get('AccessKey') !== LIBRARY_KEY) return json(401, {});
    if (this.refuse) return json(500, {});
    const [, video, action, lang] = url.pathname
      .replace(`/library/${LIBRARY}/videos`, '')
      .split('/');
    if (init?.method === 'POST' && action === 'captions') {
      const body = JSON.parse(String(init.body)) as {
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

  beforeAll(async () => {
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
  });
  afterAll(async () => {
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

    it('Bunny refusing the captions counts as the job’s failure and writes no transcript (REQ-TRN-013)', async () => {
      const { video, job } = await sentAndReady();
      stream.refuse = true;
      expect(
        await post(`/v1/media-jobs/${job}/transcript`, answer(video)),
      ).toEqual({ status: 200, body: { retry: true } });
      expect(await transcriptOf(video)).toBeUndefined();
      expect(await transcribeJob(video)).toMatchObject({
        failures: 1,
        outcome: null,
      });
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
