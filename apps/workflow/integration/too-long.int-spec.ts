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
import type { WriterBunny } from '../src/app/bunny';
import {
  answerFailed,
  answerJob as writeAnswer,
  answerReady,
  type AnswerResult,
  type WriterAnswer,
} from '../src/app/media-jobs';
import { renderedJob, uploadPassFor } from '../src/app/render';

/** Bunny, as asked a file's real size: small. No video here has a picture, so nothing else is asked. */
const smallFiles = {
  originalBytes: async () => 1000,
} as unknown as WriterBunny;

/** The writer's answer. */
const answerJob = async (
  db: Surreal,
  job: string,
  video: string,
  answer: WriterAnswer,
  at: string,
) =>
  answer.outcome === 'ready'
    ? ((await answerReady(
        db,
        smallFiles,
        job,
        video,
        answer,
        at,
      )) as AnswerResult)
    : writeAnswer(db, job, video, answer, at);

/**
 * A story is sent before the video host has read its file (REQ-SHR-014), so the length is judged
 * when the result writer applies the host's answer, against a real SurrealDB (TL1): over the
 * owner's limit, a story waiting for review goes back to them, with why, in the same write.
 */
describe('a file whose real length is over the limit', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let admin: Surreal;
  let workflow: Surreal;
  let pat: Surreal;
  let tru: Surreal;
  let n = 0;
  const LIMIT = 900;

  let clock = Date.parse('2026-12-01T10:00:00Z');
  const next = () => new Date((clock += 1000)).toISOString();
  const ready = (story: string, lengthSeconds: number): WriterAnswer => ({
    outcome: 'ready',
    title: story,
    width: 1080,
    height: 1920,
    lengthSeconds,
    thumbnailFileName: 'thumbnail.jpg',
  });
  const versionOf = async (story: string) =>
    (
      await rows<number>(
        migrator,
        `SELECT VALUE version FROM ONLY type::record('story', $story)`,
        { story },
      )
    )[0];
  const upload = async (
    story: string,
    format: 'video' | 'audio',
    person = 'pat',
  ) => {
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
  const newStory = async (
    format: 'video' | 'audio' = 'video',
    who: { db: Surreal; id: string } = { db: pat, id: 'pat' },
  ) => {
    const story = `long_${++n}`;
    await draft(who.db, story, { primaryFormat: format });
    return { story, video: await upload(story, format, who.id) };
  };
  /** The file's check job, opened or joined as Bunny's notice does. */
  const notice = async (video: string) =>
    (
      await rows<{ job: string }>(
        apiUser,
        `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
        { video },
      )
    )[0].job;
  const openJobs = (video: string) =>
    rows<{ id: string; kind: string }>(
      migrator,
      `SELECT <string> record::id(id) AS id, kind FROM mediaJob
         WHERE file = type::record('storyFile', $video) AND doneAt = NONE`,
      { video },
    );
  /** The check the submit opened, answered. */
  const answerOpenCheck = async (video: string, answer: WriterAnswer) => {
    const open = (await openJobs(video)).find((j) => j.kind === 'check');
    if (!open) throw new Error('no open check');
    return answerJob(workflow, open.id, video, answer, next());
  };
  const file = async (video: string) =>
    (
      await rows(
        migrator,
        `SELECT processing, lengthSeconds FROM ONLY type::record('storyFile', $video)`,
        { video },
      )
    )[0];
  const history = async (story: string) =>
    (
      await rows<{
        action: string;
        unusableFile?: string;
        unusableReason?: string;
      }>(
        migrator,
        `SELECT action, unusableFile, unusableReason, at FROM storyStatusLog
           WHERE story = type::record('story', $story) ORDER BY at`,
        { story },
      )
    ).map((e) =>
      [e.action, e.unusableFile, e.unusableReason].filter(Boolean).join(' '),
    );
  const status = async (story: string) =>
    (
      await rows<string>(
        migrator,
        `SELECT VALUE fn::story::status_of($this) FROM type::record('story', $story)`,
        { story },
      )
    )[0];
  const limit = (seconds: number) =>
    rows(
      migrator,
      `UPDATE submissionSettings:current SET mediaMaxSeconds = $seconds, changedBy = user:moderator`,
      { seconds },
    );
  const SENT_BACK = ['sent', 'fileUnusable recording too_long'];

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
    // Pat is held to the settings' length; Tru is a trusted submitter (REQ-SHR-140).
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
  afterEach(() => limit(LIMIT));
  afterAll(() => t?.close());

  it('a waiting video goes back to its owner in the same write, keeps its length, and is not transcribed (REQ-MOD-162, REQ-MOD-163)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    const before = await versionOf(story);

    expect(await answerOpenCheck(video, ready(story, LIMIT + 1))).toEqual({
      outcome: 'applied',
      render: null,
      transcribe: null,
    });
    expect(await file(video)).toEqual({
      processing: 'failed',
      lengthSeconds: LIMIT + 1,
    });
    expect(await status(story)).toBe('editing');
    expect(await history(story)).toEqual(SENT_BACK);
    expect(await openJobs(video)).toEqual([]);
    // One step of the owner's version for the one change they see.
    expect(await versionOf(story)).toBe(before + 1);
  });

  it('a waiting recording is judged on the person’s own upload, before its picture video is made (REQ-MOD-162, REQ-MOD-163)', async () => {
    const { story, video } = await newStory('audio');
    expect(
      await grantImage(apiUser, {
        story,
        person: 'pat',
        version: await versionOf(story),
      }),
    ).toMatchObject({ ok: true });
    await rows(
      migrator,
      `UPDATE mediaJob SET doneAt = time::now(), outcome = 'stale'
         WHERE file = type::record('storyFile', $video) RETURN NONE`,
      { video },
    );
    await submit(pat, story);

    expect(await answerOpenCheck(video, ready(story, LIMIT + 1))).toMatchObject(
      { outcome: 'applied', render: null },
    );
    expect(await file(video)).toEqual({
      processing: 'failed',
      lengthSeconds: LIMIT + 1,
    });
    // The recording, though the story has a picture.
    expect(await history(story)).toEqual(SENT_BACK);
    expect(await openJobs(video)).toEqual([]);
  });

  it.each(['video', 'audio'] as const)(
    'a %s of exactly the longest length stays waiting for review (REQ-MOD-162)',
    async (format) => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      const result = await answerOpenCheck(video, ready(story, LIMIT));
      expect(format === 'video' ? result.transcribe : result.render).not.toBe(
        null,
      );
      expect(await status(story)).toBe('pending');
      expect(await history(story)).toEqual(['sent']);
    },
  );

  it.each(['video', 'audio'] as const)(
    'a %s the video host can’t read goes back as unreadable (REQ-MOD-102, REQ-MOD-163)',
    async (format) => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      const [open] = await openJobs(video);
      const bunny = { videoStatus: async () => 'failed' as const };
      await answerFailed(workflow, bunny, open.id, video, next());
      expect(await history(story)).toEqual([
        'sent',
        'fileUnusable recording unreadable',
      ]);
    },
  );

  it.each(['video', 'audio'] as const)(
    'a %s processed before the story was sent is judged by the check that sending opens (REQ-MOD-162)',
    async (format) => {
      const { story, video } = await newStory(format);
      await answerJob(
        workflow,
        await notice(video),
        video,
        ready(story, LIMIT + 1),
        next(),
      );
      // Still being edited: nothing is judged or sent back.
      expect((await file(video))['processing']).not.toBe('failed');
      expect(await history(story)).toEqual([]);

      await submit(pat, story);
      await answerOpenCheck(video, ready(story, LIMIT + 1));
      expect(await status(story)).toBe('editing');
      expect(await history(story)).toEqual(SENT_BACK);
    },
  );

  it('a check already open when the story is sent, answered after it, judges the file once (REQ-MOD-162)', async () => {
    const { story, video } = await newStory();
    const job = await notice(video);
    await submit(pat, story);
    expect((await openJobs(video)).map((j) => j.id)).toEqual([job]);

    await answerJob(workflow, job, video, ready(story, LIMIT + 1), next());
    // The queue delivers the same job again, and a second notice opens another.
    await answerJob(workflow, job, video, ready(story, LIMIT + 1), next());
    await answerJob(
      workflow,
      await notice(video),
      video,
      ready(story, LIMIT + 1),
      next(),
    );
    expect(await history(story)).toEqual(SENT_BACK);
  });

  it('once sent back, no later answer makes the same file usable, whatever the limit is then; another file does (REQ-MOD-164)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    await answerOpenCheck(video, ready(story, LIMIT + 1));
    const version = await versionOf(story);
    await limit(LIMIT * 2);

    for (const late of [
      ready(story, LIMIT + 1),
      { outcome: 'encoding' } as const,
      { outcome: 'gone' } as const,
      ready(story, LIMIT + 1),
    ]) {
      await answerJob(workflow, await notice(video), video, late, next());
      expect((await file(video))['processing']).toBe('failed');
    }
    expect(await history(story)).toEqual(SENT_BACK);
    // What the owner sees didn't change, so an edit they have open still saves.
    expect(await versionOf(story)).toBe(version);

    const shorter = await upload(story, 'video');
    await submit(pat, story);
    await answerOpenCheck(shorter, ready(story, 60));
    expect(await status(story)).toBe('pending');
    expect((await file(shorter))['processing']).toBe('ready');
  });

  it('an unreadable file that the host later reads becomes ready again, as before (REQ-MOD-102)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    const [open] = await openJobs(video);
    await answerFailed(
      workflow,
      { videoStatus: async () => 'failed' as const },
      open.id,
      video,
      next(),
    );
    await answerJob(
      workflow,
      await notice(video),
      video,
      ready(story, 60),
      next(),
    );
    expect((await file(video))['processing']).toBe('ready');
  });

  it('a trusted submitter keeps their own, longer limit (REQ-SHR-140, REQ-MOD-162)', async () => {
    const { story, video } = await newStory('video', { db: tru, id: 'tru' });
    await submit(tru, story);
    await answerOpenCheck(video, ready(story, LIMIT + 1));
    expect(await status(story)).toBe('pending');
    expect((await file(video))['processing']).toBe('ready');
  });

  it('a published story, or one its owner is editing, is not sent back for its length after an Admin lowers the limit (REQ-MOD-162)', async () => {
    const live = await newStory();
    await submit(pat, live.story);
    await answerOpenCheck(live.video, ready(live.story, 600));
    await loadApproval(migrator, live.story);
    const edited = await newStory();
    await submit(pat, edited.story);
    await edit(pat, edited.story);

    await limit(300);
    for (const { story, video } of [live, edited]) {
      await answerJob(
        workflow,
        await notice(video),
        video,
        ready(story, 600),
        next(),
      );
      expect((await file(video))['processing']).toBe('ready');
    }
    expect(await status(live.story)).toBe('approved');
    expect(await history(edited.story)).toEqual(['sent', 'editStarted']);

    // Broken at the host later: that is why it goes back, not its length.
    await answerFailed(
      workflow,
      { videoStatus: async () => 'failed' as const },
      await notice(live.video),
      live.video,
      next(),
    );
    expect((await history(live.story)).at(-1)).toBe(
      'fileUnusable recording unreadable',
    );
  });

  describe('of a story rejected before the video host reported it', () => {
    const decide = (story: string, action: string, more = '') =>
      rows(
        admin,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: $action,
           by: user:moderator, staffEmail: 'moderator@heisreal.today' ${more} } RETURN NONE`,
        { story, action },
      );
    const NOTE = `, comment: 'Not this one'`;
    /** Sent, rejected, and only then its check is answered. */
    const rejected = async (
      format: 'video' | 'audio',
      answer: (story: string) => WriterAnswer,
    ) => {
      const { story, video } = await newStory(format);
      await submit(pat, story);
      await decide(story, 'rejected', NOTE);
      expect(await answerOpenCheck(video, answer(story))).toEqual({
        outcome: 'applied',
        render: null,
        transcribe: null,
      });
      return { story, video };
    };
    const tooLong = (story: string) => ready(story, LIMIT + 1);

    it.each(['video', 'audio'] as const)(
      'a %s too long is unusable and the story stays rejected; put back in the queue, it goes back to its owner at once (REQ-MOD-166, REQ-MOD-167)',
      async (format) => {
        const { story, video } = await rejected(format, tooLong);
        expect(await file(video)).toEqual({
          processing: 'failed',
          lengthSeconds: LIMIT + 1,
        });
        expect(await history(story)).toEqual(['sent', 'rejected']);
        expect(await openJobs(video)).toEqual([]);

        // The limit in force when the host reported the length is the one that counts.
        await limit(LIMIT * 2);
        await answerJob(
          workflow,
          await notice(video),
          video,
          tooLong(story),
          next(),
        );
        expect((await file(video))['processing']).toBe('failed');
        await decide(story, 'returnedToQueue');
        expect(await status(story)).toBe('editing');
        expect(await history(story)).toEqual([
          'sent',
          'rejected',
          'returnedToQueue',
          'fileUnusable recording too_long',
        ]);
        // The system's own step, not the moderator's.
        expect(
          await rows(
            migrator,
            `SELECT VALUE [currentStatus.actor, currentStatus.by]
               FROM type::record('story', $story)`,
            { story },
          ),
        ).toEqual([['system', undefined]]);
      },
    );

    it('can’t be approved, not even with Approve anyway (REQ-MOD-166)', async () => {
      const { story } = await rejected('video', tooLong);
      for (const more of ['', ', skippedMediaWait: true']) {
        await expect(decide(story, 'approved', more)).rejects.toThrow('media_');
      }
      expect(await status(story)).toBe('rejected');
    });

    it('sent back by a moderator, no later answer makes the file usable (REQ-MOD-164)', async () => {
      const { story, video } = await rejected('video', tooLong);
      await decide(story, 'changesRequested', NOTE);
      await limit(LIMIT * 2);
      await answerJob(
        workflow,
        await notice(video),
        video,
        tooLong(story),
        next(),
      );
      expect((await file(video))['processing']).toBe('failed');
    });

    it('within the limit, it can be put back in the queue as before (REQ-MOD-072)', async () => {
      const { story, video } = await newStory();
      await submit(pat, story);
      await decide(story, 'rejected', NOTE);
      await answerOpenCheck(video, ready(story, LIMIT));
      expect((await file(video))['processing']).toBe('ready');
      await decide(story, 'returnedToQueue');
      expect(await status(story)).toBe('pending');
    });

    it('unreadable after its length was known: put back in the queue, it goes back as unreadable (REQ-MOD-167)', async () => {
      const { story, video } = await newStory();
      await submit(pat, story);
      await answerOpenCheck(video, ready(story, 60));
      await decide(story, 'rejected', NOTE);
      await answerFailed(
        workflow,
        { videoStatus: async () => 'failed' as const },
        await notice(video),
        video,
        next(),
      );
      expect(await status(story)).toBe('rejected');
      await decide(story, 'returnedToQueue');
      expect((await history(story)).slice(-2)).toEqual([
        'returnedToQueue',
        'fileUnusable recording unreadable',
      ]);
    });
  });

  describe('a picture video', () => {
    const bunny = {
      exists: async () => true,
      createVideo: async () => randomUUID(),
      uploadPass: async () => ({}),
      pictureUrl: async () => 'https://images.example/p.webp',
    } as unknown as WriterBunny;
    /** The recording found ready while its story is edited, and its picture video under way. */
    const rendering = async (seconds: number) => {
      const { story, video } = await newStory('audio');
      const { render } = await answerJob(
        workflow,
        await notice(video),
        video,
        ready(story, seconds),
        next(),
      );
      if (!render) throw new Error('no render');
      const pass = await uploadPassFor(workflow, bunny, render.job, video);
      if (pass.outcome !== 'render') throw new Error(pass.outcome);
      const finish = () =>
        renderedJob(workflow, render.job, video, {
          renderVideoId: pass.renderVideoId,
          picture: null,
          sizeBytes: 1000,
        });
      return { story, video, made: pass.renderVideoId, finish };
    };

    it('finished after its recording was sent back changes nothing (REQ-MOD-164)', async () => {
      const { story, video, finish } = await rendering(LIMIT + 1);
      await submit(pat, story);
      await answerOpenCheck(video, ready(story, LIMIT + 1));
      expect(await history(story)).toEqual(SENT_BACK);

      expect(await finish()).toEqual({ outcome: 'stale', check: null });
      const [shown] = await rows(
        migrator,
        `SELECT VALUE <string> record::id(mediaFile) FROM ONLY type::record('story', $story)`,
        { story },
      );
      expect(shown).toBe(video);
    });

    it('already in its recording’s place when the story is sent is judged too, by the recording’s length (REQ-MOD-162)', async () => {
      const long = await rendering(LIMIT + 1);
      await long.finish();
      await submit(pat, long.story);
      await answerOpenCheck(long.made, ready(long.story, LIMIT + 1));
      expect(await history(long.story)).toEqual(SENT_BACK);

      // Rounded up a second by the video host: the recording itself is within the limit.
      const fits = await rendering(LIMIT);
      await fits.finish();
      await submit(pat, fits.story);
      await answerOpenCheck(fits.made, ready(fits.story, LIMIT + 1));
      expect(await status(fits.story)).toBe('pending');
    });
  });

  it('only the owner and api-admin read why a file was unusable, and nobody but the database writes it (REQ-MOD-163)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    await answerOpenCheck(video, ready(story, LIMIT + 1));
    const read = (db: Surreal) =>
      rows<{ unusableReason?: string }>(
        db,
        `SELECT unusableReason, at FROM storyStatusLog
           WHERE story = type::record('story', $story) ORDER BY at`,
        { story },
      );
    for (const db of [pat, admin]) {
      expect((await read(db)).at(-1)?.unusableReason).toBe('too_long');
    }
    for (const db of [
      tru,
      apiUser,
      workflow,
      await t.service('housekeeping'),
    ]) {
      expect(
        (await read(db)).filter((e) => e.unusableReason !== undefined),
      ).toEqual([]);
    }

    // A person's own step can't carry one.
    await rows(
      pat,
      `CREATE type::record('storyStatusLog', rand::ulid()) CONTENT {
         story: type::record('story', $story), action: 'sent', unusableReason: 'too_long' }`,
      { story },
    );
    expect(await history(story)).toEqual([...SENT_BACK, 'sent']);
    await expect(
      rows(
        workflow,
        `CREATE type::record('storyStatusLog', rand::ulid()) CONTENT {
           story: type::record('story', $story), action: 'fileUnusable',
           unusableFile: 'recording', unusableReason: 'too_long' }`,
        { story },
      ),
    ).resolves.toEqual([]);
    expect(await status(story)).toBe('pending');
  });
});
