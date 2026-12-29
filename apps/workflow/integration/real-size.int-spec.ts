import { randomUUID } from 'node:crypto';
import {
  agreeAll,
  createPeople,
  draft,
  edit,
  grantImage,
  grantUpload,
  loadApproval,
  rows,
  submit,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import type { Surreal } from 'surrealdb';
import { BunnyLibrary } from '../src/app/bunny';
import { type MediaAnswer } from '../src/app/media-answer';
import { answerFailed, answerJob, answerReady } from '../src/app/media-jobs';
import { renderedJob, uploadPassFor } from '../src/app/render';

const LIBRARY = '424242';
const MB = 1_000_000;
/** Each format its own limit, so a file judged by the other's shows. */
const LIMITS = { video: 20 * MB, audio: 5 * MB };
const MAX_SECONDS = 900;

/**
 * Bunny's Stream API in memory: what it says of each file's real size. The writer's real client
 * runs against it. `answers`: how it answers the next questions about a size, before `sizes`.
 */
class FakeStream {
  readonly sizes = new Map<string, number>();
  readonly asked: string[] = [];
  answers: (() => Response)[] = [];
  private readonly made = new Set<string>();

  fetch: typeof fetch = async (input, init) => {
    const [id, action] = new URL(String(input)).pathname
      .replace(`/library/${LIBRARY}/videos`, '')
      .split('/')
      .slice(1);
    if (init?.method === 'POST' && !id) {
      const guid = randomUUID();
      this.made.add(guid);
      return Response.json({ guid });
    }
    if (action === 'storage') {
      this.asked.push(id);
      const next = this.answers.shift();
      if (next) return next();
      return Response.json({
        success: true,
        data: { originals: this.sizes.get(id) ?? 1000 },
      });
    }
    return this.made.has(id)
      ? Response.json({ guid: id })
      : new Response(null, { status: 404 });
  };
}

/**
 * RM1: a file's real size, saved and judged when the result writer applies the worker's answer,
 * against a real SurrealDB. The same for a length: too-long.int-spec.ts.
 */
describe('a file’s real size', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let admin: Surreal;
  let workflow: Surreal;
  let pat: Surreal;
  let tru: Surreal;
  let stream: FakeStream;
  let bunny: BunnyLibrary;
  let n = 0;
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const next = () => new Date((clock += 1000)).toISOString();

  const one = async <T>(sql: string, vars: Record<string, unknown>) =>
    (await rows<T>(migrator, sql, vars))[0];
  const versionOf = (story: string) =>
    one<number>(
      `SELECT VALUE version FROM ONLY type::record('story', $story)`,
      { story },
    );
  type Format = 'video' | 'audio';
  const upload = async (story: string, format: Format, person = 'pat') => {
    const video = randomUUID();
    expect(
      await grantUpload(apiUser, {
        video,
        story,
        person,
        version: await versionOf(story),
        format,
      }),
    ).toMatchObject({ ok: true });
    return video;
  };
  const newStory = async (format: Format = 'video', person = 'pat') => {
    const story = `size_${++n}`;
    await draft(person === 'pat' ? pat : tru, story, {
      primaryFormat: format,
      body: undefined,
    });
    return { story, video: await upload(story, format, person) };
  };
  const notice = async (video: string) =>
    (
      await rows<{ job: string }>(
        apiUser,
        `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
        { video },
      )
    )[0].job;
  /** The worker's answer to the file's check: Bunny has it ready, and says it holds `bytes`. */
  const ready = async (
    story: string,
    video: string,
    bytes?: number,
    { seconds = 60, job }: { seconds?: number; job?: string } = {},
  ) => {
    if (bytes !== undefined) stream.sizes.set(video, bytes);
    const answer: Extract<MediaAnswer, { outcome: 'ready' }> = {
      outcome: 'ready',
      title: story,
      width: 1080,
      height: 1920,
      lengthSeconds: seconds,
      thumbnailFileName: 'thumbnail.jpg',
    };
    return answerReady(
      workflow,
      bunny,
      job ?? (await notice(video)),
      video,
      answer,
      next(),
    );
  };
  const file = (video: string) =>
    one<Record<string, unknown>>(
      `SELECT processing, realSizeBytes FROM ONLY type::record('storyFile', $video)`,
      { video },
    );
  const status = (story: string) =>
    one<string>(
      `SELECT VALUE fn::story::status_of($this) FROM type::record('story', $story)`,
      { story },
    );
  const history = async (story: string) =>
    (
      await rows<Record<string, string | undefined>>(
        migrator,
        `SELECT action, unusableFile, unusableReason, at FROM storyStatusLog
           WHERE story = type::record('story', $story) ORDER BY at`,
        { story },
      )
    ).map((e) =>
      [e['action'], e['unusableFile'], e['unusableReason']]
        .filter(Boolean)
        .join(' '),
    );
  const openKinds = async (video: string) =>
    rows<string>(
      migrator,
      `SELECT VALUE kind FROM mediaJob
         WHERE file = type::record('storyFile', $video) AND doneAt = NONE`,
      { video },
    );
  const settings = (video: number, audio: number) =>
    rows(
      migrator,
      `UPDATE submissionSettings:current SET videoMaxBytes = $video, audioMaxBytes = $audio,
         mediaMaxSeconds = ${MAX_SECONDS}, changedBy = user:moderator`,
      { video, audio },
    );
  const decide = (story: string, action: string, note?: string) =>
    rows(
      admin,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: $action,
         by: user:moderator, staffEmail: 'moderator@heisreal.today', comment: $note } RETURN NONE`,
      { story, action, note },
    );
  const SENT_BACK = ['sent', 'fileUnusable recording too_big'];

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    admin = await t.service('api_admin');
    workflow = await t.service('workflow');
    await createPeople(t, {
      pat: 'user_pat',
      tru: 'user_tru',
      moderator: 'user_mod',
    });
    await rows(
      migrator,
      `FOR $p IN [user:pat, user:tru] {
         UPSERT type::record('submitterLimits', record::id($p)) SET user = $p, openDraftsMax = 100,
           submissionsPer7Days = 100, uploadRequestsPerHour = 100, uploadsPer7Days = 100,
           trusted = $p = user:tru };`,
    );
    pat = await t.person('user_pat');
    tru = await t.person('user_tru');
    await agreeAll(pat);
    await agreeAll(tru);
  });
  beforeEach(async () => {
    await settings(LIMITS.video, LIMITS.audio);
    stream = new FakeStream();
    bunny = new BunnyLibrary(
      {
        libraryId: LIBRARY,
        imagesCdnHost: 'images.example.b-cdn.net',
        soundCdnHost: 'sound.example.b-cdn.net',
        libraryKey: async () => 'library-key',
        imagesTokenKey: async () => 'images-key',
        soundTokenKey: async () => 'sound-key',
      },
      (input, init) => stream.fetch(input, init),
    );
  });
  afterAll(() => t?.close());

  describe.each(['video', 'audio'] as const)('of a waiting %s', (format) => {
    it('one byte over the limit: the story goes back to its owner in the same write, and nothing is made of the file (REQ-MOD-180, REQ-MOD-182)', async () => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      const before = await versionOf(story);
      expect(await ready(story, video, LIMITS[format] + 1)).toEqual({
        outcome: 'applied',
        render: null,
        transcribe: null,
      });
      expect(await file(video)).toEqual({
        processing: 'failed',
        realSizeBytes: LIMITS[format] + 1,
      });
      expect(await status(story)).toBe('editing');
      expect(await history(story)).toEqual(SENT_BACK);
      expect(await openKinds(video)).toEqual([]);
      expect(await versionOf(story)).toBe(before + 1);
    });

    it('exactly the limit: saved, and the story stays waiting (REQ-MOD-180)', async () => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      await ready(story, video, LIMITS[format]);
      expect((await file(video))['realSizeBytes']).toBe(LIMITS[format]);
      expect(await status(story)).toBe('pending');
      expect(await openKinds(video)).toEqual([
        format === 'video' ? 'transcribe' : 'render',
      ]);
    });

    it('a trusted submitter keeps their own, larger limit (REQ-SHR-140, REQ-MOD-180)', async () => {
      const { story, video } = await newStory(format, 'tru');
      await submit(tru, story);
      await ready(story, video, LIMITS[format] + 1);
      expect(await status(story)).toBe('pending');
    });

    it('too big and too long gives one reason, too big (REQ-MOD-184)', async () => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      await ready(story, video, LIMITS[format] + 1, {
        seconds: MAX_SECONDS + 1,
      });
      expect(await history(story)).toEqual(SENT_BACK);
    });

    it('found while the story was rejected: it stays rejected, can’t be approved, and goes back when put back in the queue, whatever the limit is then (REQ-MOD-181)', async () => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      await decide(story, 'rejected', 'Not this one');
      await ready(story, video, LIMITS[format] + 1);
      expect(await history(story)).toEqual(['sent', 'rejected']);
      await expect(decide(story, 'approved')).rejects.toThrow('media_');

      await settings(LIMITS.video * 2, LIMITS.audio * 2);
      await decide(story, 'returnedToQueue');
      expect(await status(story)).toBe('editing');
      expect((await history(story)).slice(-2)).toEqual([
        'returnedToQueue',
        'fileUnusable recording too_big',
      ]);
    });
  });

  it('the same file checked again after a change has its new size saved and judged (REQ-MOD-180)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    await ready(story, video, 2 * MB);
    expect(await file(video)).toEqual({
      processing: 'ready',
      realSizeBytes: 2 * MB,
    });
    await ready(story, video, 3 * MB);
    expect((await file(video))['realSizeBytes']).toBe(3 * MB);
    expect(await status(story)).toBe('pending');
    await ready(story, video, LIMITS.video + 1);
    expect(await history(story)).toEqual(SENT_BACK);
  });

  it('once found too big, no later answer makes the same file usable; another file does (REQ-MOD-183)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    await ready(story, video, LIMITS.video + 1);
    const version = await versionOf(story);
    await settings(LIMITS.video * 2, LIMITS.audio);
    for (const late of ['encoding', 'gone'] as const) {
      await answerJob(
        workflow,
        await notice(video),
        video,
        { outcome: late },
        next(),
      );
      await ready(story, video, 1000, { seconds: MAX_SECONDS + 1 });
      expect((await file(video))['processing']).toBe('failed');
    }
    await answerFailed(
      workflow,
      { videoStatus: async () => 'failed' as const },
      await notice(video),
      video,
      next(),
    );
    await ready(story, video, 1000);
    expect((await file(video))['processing']).toBe('failed');
    expect(await history(story)).toEqual(SENT_BACK);
    expect(await versionOf(story)).toBe(version);

    const smaller = await upload(story, 'video');
    await submit(pat, story);
    await ready(story, smaller, 1000);
    expect(await status(story)).toBe('pending');
  });

  it('a published story, or one its owner is editing, is not sent back for its size, and the size is saved (REQ-MOD-180)', async () => {
    const live = await newStory();
    await submit(pat, live.story);
    await ready(live.story, live.video, 2 * MB);
    await loadApproval(migrator, live.story);
    const edited = await newStory();
    await submit(pat, edited.story);
    await edit(pat, edited.story);
    for (const { story, video } of [live, edited]) {
      await ready(story, video, LIMITS.video + 1);
      expect(await file(video)).toEqual({
        processing: 'ready',
        realSizeBytes: LIMITS.video + 1,
      });
    }
    expect(await status(live.story)).toBe('approved');
    expect(await history(edited.story)).toEqual(['sent', 'editStarted']);
  });

  it('a file Bunny can’t read has no real size, and goes back as unreadable (REQ-MOD-163)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    await ready(story, video, 2 * MB);
    await answerFailed(
      workflow,
      { videoStatus: async () => 'failed' as const },
      await notice(video),
      video,
      next(),
    );
    expect(await file(video)).toEqual({ processing: 'failed' });
    expect((await history(story)).at(-1)).toBe(
      'fileUnusable recording unreadable',
    );
  });

  describe('when Bunny gives none', () => {
    const jobRow = (id: string) =>
      one<Record<string, unknown>>(
        `SELECT failures, lastError, outcome, errorType FROM ONLY type::record('mediaJob', $id)`,
        { id },
      );
    const busy = () => new Response(null, { status: 429 });

    it('nothing is written and the job comes back; the next answer saves the size (REQ-MOD-185)', async () => {
      const { story, video } = await newStory();
      await submit(pat, story);
      const job = await notice(video);
      stream.answers = [busy];
      expect(await ready(story, video, 2 * MB, { job })).toEqual({
        retry: true,
      });
      expect(await file(video)).toEqual({});
      expect(await jobRow(job)).toEqual({
        failures: 1,
        lastError: 'bunny_size_missing',
      });
      expect(await status(story)).toBe('pending');

      expect(await ready(story, video, 2 * MB, { job })).toMatchObject({
        outcome: 'applied',
      });
      expect((await file(video))['processing']).toBe('ready');
    });

    it('three times: the job gives up as ours, the story stays waiting, and the nightly clean-up may check the file again (REQ-MOD-185, REQ-MOD-107)', async () => {
      const { story, video } = await newStory();
      await submit(pat, story);
      const job = await notice(video);
      stream.answers = [
        busy,
        () => new Response(null, { status: 401 }),
        () => Response.json({ success: true, data: { originals: 0 } }),
      ];
      await ready(story, video, undefined, { job });
      await ready(story, video, undefined, { job });
      expect(await jobRow(job)).toMatchObject({ lastError: 'bunny_refused' });
      expect(await ready(story, video, undefined, { job })).toEqual({
        retry: false,
        outcome: 'gave_up',
      });
      expect(await jobRow(job)).toMatchObject({
        outcome: 'gave_up',
        errorType: 'bunny_unavailable',
      });
      expect(await file(video)).toEqual({});
      expect(await status(story)).toBe('pending');
      expect(
        await one(
          `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
          { video },
        ),
      ).toMatchObject({ retry: true });
    });

    it('the write itself refuses a person’s ready file without one', async () => {
      const { story, video } = await newStory();
      await expect(
        answerJob(
          workflow,
          await notice(video),
          video,
          {
            outcome: 'ready',
            title: story,
            width: 1080,
            height: 1920,
            lengthSeconds: 60,
            thumbnailFileName: 'thumbnail.jpg',
          },
          next(),
        ),
      ).rejects.toThrow('media_size_missing');
      expect(await file(video)).toEqual({});
    });

    it('Bunny isn’t asked about a file its story no longer shows', async () => {
      const { story, video } = await newStory();
      const job = await notice(video);
      await upload(story, 'video');
      expect(await ready(story, video, 1000, { job })).toMatchObject({
        outcome: 'gone',
      });
      expect(stream.asked).toEqual([]);
    });
  });

  describe('of a picture video', () => {
    /** The worker's render: the pass, then the new video in its source's place; its check job. */
    const render = async (job: string, from: string) => {
      const pass = await uploadPassFor(workflow, bunny, job, from);
      if (pass.outcome !== 'render') throw new Error(pass.outcome);
      const { check } = await renderedJob(workflow, job, from, {
        renderVideoId: pass.renderVideoId,
        picture: pass.picture,
        sizeBytes: LIMITS.audio * 3,
      });
      if (!check) throw new Error('no check');
      return { made: pass.renderVideoId, check: check.job };
    };
    /** An audio draft whose recording of `bytes` was checked and made into a picture video. */
    const rendered = async (bytes: number) => {
      const { story, video } = await newStory('audio');
      const answer = await ready(story, video, bytes);
      if (!('render' in answer) || !answer.render) throw new Error('no render');
      return {
        story,
        recording: video,
        ...(await render(answer.render.job, video)),
      };
    };

    it('is its recording’s: Bunny isn’t asked the picture video’s own (REQ-MOD-180)', async () => {
      const { story, made, check, recording } = await rendered(LIMITS.audio);
      await submit(pat, story);
      await ready(story, made, LIMITS.audio * 3, { job: check });
      expect(stream.asked).toEqual([recording]);
      expect(await file(made)).toEqual({
        processing: 'ready',
        realSizeBytes: LIMITS.audio,
      });
      expect(await status(story)).toBe('pending');
    });

    it('sends the story back when the recording is over the limit (REQ-MOD-180)', async () => {
      const { story, made, check } = await rendered(LIMITS.audio + 1);
      await submit(pat, story);
      await ready(story, made, undefined, { job: check });
      expect(await history(story)).toEqual(SENT_BACK);
      expect(await file(made)).toEqual({
        processing: 'failed',
        realSizeBytes: LIMITS.audio + 1,
      });
    });

    it('judged before Bunny has finished the picture video, the finding stays too big (REQ-MOD-180, REQ-MOD-183)', async () => {
      const { story, made, check } = await rendered(LIMITS.audio + 1);
      await submit(pat, story);
      await answerJob(workflow, check, made, { outcome: 'encoding' }, next());
      expect(await history(story)).toEqual(SENT_BACK);
      await ready(story, made);
      expect((await file(made))['processing']).toBe('failed');
    });

    it('is kept through a changed picture and once the recording’s row is gone (REQ-MOD-180)', async () => {
      const first = await rendered(3 * MB);
      const { story } = first;
      await ready(story, first.made, undefined, { job: first.check });
      await rows(migrator, `DELETE type::record('storyFile', $recording)`, {
        recording: first.recording,
      });
      expect(
        await grantImage(apiUser, {
          story,
          person: 'pat',
          version: await versionOf(story),
        }),
      ).toMatchObject({ ok: true });
      const job = await one<string>(
        `SELECT VALUE <string> record::id(id) FROM mediaJob
           WHERE file = type::record('storyFile', $made) AND kind = 'render' AND doneAt = NONE`,
        { made: first.made },
      );
      const second = await render(job, first.made);
      await ready(story, second.made, undefined, { job: second.check });
      await rows(migrator, `DELETE type::record('storyFile', $made)`, {
        made: first.made,
      });
      // A later check, with nothing left to read it from.
      await ready(story, second.made);
      expect((await file(second.made))['realSizeBytes']).toBe(3 * MB);
    });
  });

  // Last: it takes the field away.
  it('while the database hasn’t been updated yet, an answer is saved without the size and its job isn’t lost', async () => {
    const sent = await newStory();
    await submit(pat, sent.story);
    const recording = await newStory('audio');
    const jobs = [await notice(sent.video), await notice(recording.video)];
    await rows(migrator, `REMOVE FIELD realSizeBytes ON storyFile`);

    expect(
      await ready(sent.story, sent.video, MB, { job: jobs[0] }),
    ).toMatchObject({ outcome: 'applied' });
    expect((await file(sent.video))['processing']).toBe('ready');
    expect(
      await ready(recording.story, recording.video, MB, { job: jobs[1] }),
    ).toMatchObject({ outcome: 'applied', render: { kind: 'render' } });
    for (const id of jobs) {
      expect(
        await one(
          `SELECT outcome, failures FROM ONLY type::record('mediaJob', $id)`,
          { id },
        ),
      ).toEqual({ outcome: 'applied', failures: 0 });
    }
  });
});
