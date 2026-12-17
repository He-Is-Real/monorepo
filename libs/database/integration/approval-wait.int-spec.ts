import type { Surreal } from 'surrealdb';
import {
  agreeAll,
  createPeople,
  outcome,
  rows,
  run,
  TestDatabase,
  trustSubmitters,
} from './support/harness';
import { draft, edit, processed, step, submit } from './support/world';

/**
 * A moderator's approval waits for the media (Joel, 2026-11-07,
 * media-worker-final.html section 3):
 * - the upload cooldown: not while the last upload link signed for the story's video, audio file
 *   or picture could still replace it (an hour for video and audio, 10 minutes for a picture,
 *   from the row's `at` or a resume's `renewedAt`); the refusal says when it can be approved;
 * - an open media job: not while a check or render for those files hasn't ended;
 * - the transcript (TC21): not while the story's video or audio file has none.
 * An Admin may approve anyway (the last two), and the approval records it. No rule touches the system
 * hiding or showing again an approved story when its files change.
 */
describe('a moderator’s approval waits for the media', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let admin: Surreal;
  let workflow: Surreal;
  let pat: Surreal;
  let n = 0;

  const truth = <T = Record<string, unknown>>(
    sql: string,
    vars?: Record<string, unknown>,
  ) => rows<T>(migrator, sql, vars);

  /**
   * Pat's story, sent for review, its files processed: a video uploaded
   * `video` ago (a SurrealQL duration) and/or a picture uploaded `picture` ago. Answers its id.
   */
  const waiting = async (files: {
    video?: string;
    audio?: string;
    picture?: string;
    /** false: its video or audio file has no transcript yet. */
    transcribed?: boolean;
  }) => {
    const id = `wait_${++n}`;
    const format = files.video ? 'video' : files.audio ? 'audio' : 'written';
    await draft(pat, id, {
      primaryFormat: format,
      ...(format === 'written' ? {} : { body: undefined }),
    });
    const ago = files.video ?? files.audio;
    if (ago) {
      await run(
        migrator,
        `CREATE type::record('storyFile', $id + '-media') CONTENT {
           story: type::record('story', $id), person: user:pat, format: $format,
           contentType: 'x/y', sizeBytes: 1000, storyVersion: 1,
           at: time::now() - <duration> $ago };
         UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $id + '-media');`,
        { id, format, ago },
      );
    }
    if (files.picture) {
      await run(
        migrator,
        `LET $path = 'stories/' + $id + '/' + string::repeat('a', 32) + '.webp';
         CREATE type::record('storyFile', $path) CONTENT {
           story: type::record('story', $id), person: user:pat, format: 'image',
           contentType: 'image/webp', sizeBytes: 1000, storyVersion: 1, width: 900,
           height: 1200, at: time::now() - <duration> $ago };
         UPDATE type::record('story', $id) SET image = { file: type::record('storyFile', $path) };`,
        { id, ago: files.picture },
      );
    }
    expect(await submit(pat, id)).toHaveLength(1);
    // The writer answers the check written at Submit.
    await processed(workflow, id, { transcribed: files.transcribed });
    return id;
  };

  /** A moderator's approval, as api-admin adds it (`extra`: e.g. skippedMediaWait). */
  const approve = (id: string, extra: Record<string, unknown> = {}) =>
    outcome(
      admin,
      `CREATE storyStatusLog CONTENT object::extend({ story: type::record('story', $id),
         action: 'approved', by: user:moderator, staffEmail: 'moderator@heisreal.today' }, $extra)`,
      { id, extra },
    );
  const statusOf = async (id: string) =>
    (
      await truth<string>(
        `SELECT VALUE fn::story::status_of($this) FROM ONLY type::record('story', $id)`,
        { id },
      )
    )[0];
  /** The story's file of `which`'s key. */
  const fileOf = async (id: string, which: 'mediaFile' | 'image.file') =>
    (
      await truth<string>(
        `SELECT VALUE record::id(${which}) FROM ONLY type::record('story', $id)`,
        { id },
      )
    )[0];
  /** The moderator's wait at `$now` (a SurrealQL expression), as the approval judges it. */
  const waitAt = async (id: string, now: string) =>
    (
      await truth<string | null>(
        `LET $s = (SELECT * FROM ONLY type::record('story', $id));
         RETURN fn::story::approval_wait($s, ${now});`,
        { id },
      )
    )[0] ?? null;
  /** When the file's link runs out (its `at` plus the link's length). */
  const linkEnds = async (key: string) =>
    (
      await truth<string>(
        `SELECT VALUE <string> time::ceil(at + fn::upload::link_lifetime(format), 1s)
         FROM ONLY type::record('storyFile', $key)`,
        { key },
      )
    )[0];
  /** api-user opens a job for the file (fn::media::queue_job); answers the job's id. */
  const openJob = async (key: string, kind = 'check', reason = 'submitted') =>
    (
      await rows<{ job: string }>(
        apiUser,
        `RETURN fn::media::queue_job(type::record('storyFile', $key), $kind, $reason)`,
        { key, kind, reason },
      )
    )[0].job;
  /** The result writer ends the job. */
  const endJob = (job: string) =>
    run(
      workflow,
      `UPDATE type::record('mediaJob', $job) SET outcome = 'applied', doneAt = time::now()`,
      { job },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    admin = await t.service('api_admin');
    workflow = await t.service('workflow');
    await createPeople(t, { pat: 'user_pat', moderator: 'user_mod' });
    await trustSubmitters(t, 'pat');
    pat = await t.person('user_pat');
    await agreeAll(pat);
  });
  afterAll(() => t?.close());

  describe('the upload cooldown', () => {
    it('refuses while the video’s upload link could still be used, saying when it can be approved (REQ-MOD-088)', async () => {
      const id = await waiting({ video: '30m' });
      expect(await approve(id)).toEqual({
        ok: false,
        error: expect.stringContaining(
          `media_recently_uploaded: the story’s file was uploaded recently; it can be approved after ${await linkEnds(`${id}-media`)}`,
        ),
      });
      expect(await statusOf(id)).toBe('pending');
    });

    it('approves once the video’s hour is up (REQ-MOD-089)', async () => {
      const id = await waiting({ video: '61m' });
      expect(await approve(id)).toMatchObject({ ok: true });
      expect(await statusOf(id)).toBe('approved');
    });

    it('a picture’s link lasts 10 minutes (REQ-MOD-089)', async () => {
      const recent = await waiting({ picture: '5m' });
      expect(await approve(recent)).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          `media_recently_uploaded: the story’s file was uploaded recently; it can be approved after ${await linkEnds(await fileOf(recent, 'image.file'))}`,
        ),
      });
      const older = await waiting({ picture: '11m' });
      expect(await approve(older)).toMatchObject({ ok: true });
    });

    it('waits for the later of the story’s two files', async () => {
      const id = await waiting({ video: '2h', picture: '5m' });
      expect(await approve(id)).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_recently_uploaded:'),
      });
    });

    it('a resume’s new link starts the wait again (REQ-MOD-089)', async () => {
      const id = `wait_${++n}`;
      await draft(pat, id, { primaryFormat: 'video', body: undefined });
      await run(
        migrator,
        `CREATE type::record('storyFile', $id + '-media') CONTENT {
           story: type::record('story', $id), person: user:pat, format: 'video',
           contentType: 'x/y', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d };
         UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $id + '-media');`,
        { id },
      );
      // api-user signs the link again (fn::upload::renew) before the person submits.
      await run(
        apiUser,
        `RETURN fn::upload::renew(type::record('story', $id), user:pat, $id + '-media')`,
        { id },
      );
      await processed(workflow, id);
      await submit(pat, id);
      expect(await approve(id)).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_recently_uploaded:'),
      });
    });

    it('ends exactly when the link does: refused a millisecond before, approved from then', async () => {
      const video = await waiting({ video: '1d' });
      const picture = await waiting({ picture: '1d' });
      for (const [id, key, length] of [
        [video, `${video}-media`, '1h'],
        [picture, await fileOf(picture, 'image.file'), '10m'],
      ]) {
        const at = (
          await truth<string>(
            `SELECT VALUE <string> at FROM ONLY type::record('storyFile', $key)`,
            { key },
          )
        )[0];
        const end = `<datetime> '${at}' + ${length}`;
        expect({ key, before: await waitAt(id, `${end} - 1ms`) }).toEqual({
          key,
          before: expect.stringContaining('media_recently_uploaded:'),
        });
        expect({ key, atEnd: await waitAt(id, end) }).toEqual({
          key,
          atEnd: null,
        });
      }
    });
  });

  describe('an open media job', () => {
    it('refuses while a job for the story’s video is open, and approves once it ends (REQ-SAV-005, REQ-MOD-090)', async () => {
      const id = await waiting({ video: '1d' });
      const job = await openJob(`${id}-media`);
      expect(await approve(id)).toEqual({
        ok: false,
        error: expect.stringContaining(
          'media_still_processing: the story’s media is still being processed',
        ),
      });
      await endJob(job);
      expect(await approve(id)).toMatchObject({ ok: true });
    });

    it('an audio story whose picture video is still being made can’t be approved (REQ-SAV-005, REQ-MOD-090, REQ-MOD-155)', async () => {
      const id = await waiting({ audio: '1d', picture: '1d' });
      const job = await openJob(`${id}-media`, 'render', 'picture_changed');
      expect(await approve(id)).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_still_processing:'),
      });
      await endJob(job);
      expect(await approve(id)).toMatchObject({ ok: true });
    });

    it('a job for the story’s picture counts too (REQ-SAV-005, REQ-MOD-090)', async () => {
      const id = await waiting({ picture: '1d' });
      await openJob(await fileOf(id, 'image.file'));
      expect(await approve(id)).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_still_processing:'),
      });
    });

    it('doesn’t stop the system hiding the story and showing it again (REQ-MOD-093)', async () => {
      const id = await waiting({ video: '1d' });
      expect(await approve(id)).toMatchObject({ ok: true });
      const key = `${id}-media`;
      await openJob(key, 'check', 'bunny_finished');
      await run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET processing = 'processing'`,
        { key },
      );
      expect(await statusOf(id)).toBe('hidden');
      await run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET processing = 'ready'`,
        { key },
      );
      expect(await statusOf(id)).toBe('approved');
      // A moderator's "show again" is an approval: it waits.
      await run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET processing = 'processing'`,
        { key },
      );
      await run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET processing = 'ready', lengthSeconds = 61`,
        { key },
      );
      await step(admin, id, 'hiddenByModerator');
      expect(
        await outcome(
          admin,
          `CREATE storyStatusLog CONTENT { story: type::record('story', $id),
             action: 'shownByModerator', by: user:moderator, staffEmail: 'moderator@heisreal.today' }`,
          { id },
        ),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_still_processing:'),
      });
    });
  });

  describe('the transcript (TC21)', () => {
    const MAKING = {
      ok: false,
      error: expect.stringContaining(
        'transcript_not_ready: the transcript of the story’s video or audio is still being made',
      ),
    };
    const NONE_COMING = {
      ok: false,
      error: expect.stringContaining(
        'transcript_unavailable: the transcript of the story’s video or audio couldn’t be made',
      ),
    };
    /** The result writer applies a check that finds the story's file ready. */
    const checkedReady = (id: string) =>
      run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET processing = 'ready',
           checkedAt = time::now() RETURN NONE;
         UPDATE mediaJob SET doneAt = time::now(), outcome = 'applied'
           WHERE file = type::record('storyFile', $key) AND kind = 'check' AND doneAt = NONE
           RETURN NONE;`,
        { key: `${id}-media` },
      );
    const transcribeJobs = (id: string) =>
      truth<{ open: boolean }>(
        `SELECT doneAt = NONE AS open, queuedAt FROM mediaJob
         WHERE file = type::record('storyFile', $key) AND kind = 'transcribe'
         ORDER BY queuedAt ASC`,
        { key: `${id}-media` },
      ).then((jobs) => jobs.map((j) => j.open));
    /** The transcribe job gives up, as after the worker's third failure. */
    const giveUp = (id: string) =>
      run(
        workflow,
        `UPDATE mediaJob SET doneAt = time::now(), outcome = 'gave_up', errorType = 'other',
           lastError = 'no_speech'
         WHERE file = type::record('storyFile', $key) AND kind = 'transcribe' AND doneAt = NONE`,
        { key: `${id}-media` },
      );
    /** The worker's answer: the transcript is on the file and the job has ended. */
    const transcribe = (id: string) =>
      run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET
           transcript = [{ startMs: 0, text: 'A made-up transcript.' }] RETURN NONE;
         UPDATE mediaJob SET doneAt = time::now(), outcome = 'applied'
           WHERE file = type::record('storyFile', $key) AND kind = 'transcribe' AND doneAt = NONE
           RETURN NONE;`,
        { key: `${id}-media` },
      );
    const showAgain = (id: string, extra: Record<string, unknown> = {}) =>
      outcome(
        admin,
        `CREATE storyStatusLog CONTENT object::extend({ story: type::record('story', $id),
           action: 'shownByModerator', by: user:moderator,
           staffEmail: 'moderator@heisreal.today' }, $extra)`,
        { id, extra },
      );

    it.each(['video', 'audio'] as const)(
      'refuses a Moderator’s approval of %s while its transcript is being made, and approves once it is there (REQ-TRN-015)',
      async (format) => {
        const id = await waiting({ [format]: '1d', transcribed: false });
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([true]);
        expect(await approve(id)).toEqual(MAKING);
        expect(await statusOf(id)).toBe('pending');
        await transcribe(id);
        expect(await approve(id)).toMatchObject({ ok: true });
      },
    );

    it('says the transcript couldn’t be made once its job gave up, not that it is coming (REQ-TRN-025)', async () => {
      const id = await waiting({ video: '1d', transcribed: false });
      await checkedReady(id);
      await giveUp(id);
      expect(await approve(id)).toEqual(NONE_COMING);
    });

    it('says so too when no job is coming: none was ever opened, or the worker never answered it (REQ-TRN-025)', async () => {
      const never = await waiting({ video: '1d', transcribed: false });
      expect(await transcribeJobs(never)).toEqual([]);
      expect(await approve(never)).toEqual(NONE_COMING);

      // Lost: sent on its first evening and the three after, the last over 12 hours ago.
      const lost = await waiting({ video: '1d', transcribed: false });
      await checkedReady(lost);
      const sent = (ago: string) =>
        run(
          migrator,
          `UPDATE mediaJob SET sends = 4, sentAt = time::now() - <duration> $ago
           WHERE file = type::record('storyFile', $key) AND kind = 'transcribe'`,
          { key: `${lost}-media`, ago },
        );
      await sent('11h');
      expect(await approve(lost)).toEqual(MAKING);
      await sent('13h');
      expect(await approve(lost)).toEqual(NONE_COMING);
    });

    it('an Admin may approve in both cases, and the entry records it (REQ-MOD-091)', async () => {
      for (const gaveUp of [false, true]) {
        const id = await waiting({ video: '1d', transcribed: false });
        await checkedReady(id);
        if (gaveUp) await giveUp(id);
        expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
          ok: true,
        });
        expect(
          await rows(
            admin,
            `SELECT VALUE currentStatus.skippedMediaWait FROM ONLY type::record('story', $id)`,
            { id },
          ),
        ).toEqual([true]);
      }
    });

    it('an Admin still can’t skip the upload link’s time, or a file that isn’t ready (REQ-MOD-086, REQ-MOD-091)', async () => {
      const recent = await waiting({ video: '5m', transcribed: false });
      expect(await approve(recent, { skippedMediaWait: true })).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_recently_uploaded:'),
      });
      const broken = await waiting({ video: '1d', transcribed: false });
      await run(
        workflow,
        `UPDATE type::record('storyFile', $key) SET processing = 'processing'`,
        { key: `${broken}-media` },
      );
      // Not "the transcript couldn't be made": no one can approve this one.
      expect(await approve(broken)).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_not_ready:'),
      });
    });

    it('a written story never waits for a transcript (REQ-TRN-015)', async () => {
      expect(await approve(await waiting({}))).toMatchObject({ ok: true });
      expect(await approve(await waiting({ picture: '1d' }))).toMatchObject({
        ok: true,
      });
    });

    it('holds a Moderator’s Show again, never the system’s hide and restore (REQ-MOD-093)', async () => {
      const id = await waiting({ video: '1d', transcribed: false });
      await checkedReady(id);
      expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
        ok: true,
      });
      for (const [processing, status] of [
        ['processing', 'hidden'],
        ['ready', 'approved'],
      ]) {
        await run(
          workflow,
          `UPDATE type::record('storyFile', $key) SET processing = $processing`,
          { key: `${id}-media`, processing },
        );
        expect(await statusOf(id)).toBe(status);
      }
      await step(admin, id, 'hiddenByModerator');
      expect(await showAgain(id)).toEqual(MAKING);
      expect(await showAgain(id, { skippedMediaWait: true })).toMatchObject({
        ok: true,
      });
    });

    describe('every story a Moderator can approve or show has its transcript made (REQ-TRN-010)', () => {
      it('a file that was ready before the story was sent', async () => {
        const id = `wait_${++n}`;
        await draft(pat, id, { primaryFormat: 'video', body: undefined });
        await run(
          migrator,
          `CREATE type::record('storyFile', $id + '-media') CONTENT {
             story: type::record('story', $id), person: user:pat, format: 'video',
             contentType: 'x/y', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d };
           UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $id + '-media');`,
          { id },
        );
        await processed(workflow, id, { transcribed: false });
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([]);
        await submit(pat, id);
        // Sending opens a check: until it ends, that is what a Moderator waits for.
        expect(await approve(id)).toMatchObject({
          ok: false,
          error: expect.stringContaining('media_still_processing:'),
        });
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([true]);
      });

      it('a story sent back and sent again with the same file tries again after a give-up', async () => {
        const id = await waiting({ video: '1d', transcribed: false });
        await checkedReady(id);
        await giveUp(id);
        await step(admin, id, 'changesRequested');
        await submit(pat, id);
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([false, true]);
        expect(await approve(id)).toEqual(MAKING);
        await edit(pat, id);
        await submit(pat, id);
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([false, true]);
      });

      it.each([
        ['rejected, then put back in the waiting list', 'rejected'],
        ['taken down', 'hiddenByModerator'],
      ])('a story %s before its file’s check ended', async (_name, action) => {
        const id = await waiting({ video: '1d', transcribed: false });
        await openJob(`${id}-media`);
        if (action === 'hiddenByModerator') {
          expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
            ok: true,
          });
        }
        await step(admin, id, action);
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([true]);
        if (action === 'rejected') {
          expect(await approve(id)).toEqual(MAKING);
          await step(admin, id, 'returnedToQueue');
          expect(await approve(id)).toEqual(MAKING);
        } else {
          expect(await showAgain(id)).toEqual(MAKING);
        }
      });

      it('a story published while its file’s check was still open', async () => {
        const id = await waiting({ video: '1d', transcribed: false });
        await openJob(`${id}-media`);
        expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
          ok: true,
        });
        await checkedReady(id);
        expect(await transcribeJobs(id)).toEqual([true]);
        expect(await statusOf(id)).toBe('approved');
      });
    });
  });

  describe('an Admin may skip the processing, never the upload cooldown (G11)', () => {
    it('during the cooldown approve anyway is refused too, saying when it can be approved (REQ-SAV-005, REQ-MOD-091)', async () => {
      const id = await waiting({ video: '5m' });
      await openJob(`${id}-media`);
      expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          `media_recently_uploaded: the story’s file was uploaded recently; it can be approved after ${await linkEnds(`${id}-media`)}`,
        ),
      });
      expect(await statusOf(id)).toBe('pending');
    });

    it('approves with a job still open once the cooldown is over, and the entry records it for api-admin only (REQ-SAV-005, REQ-MOD-091)', async () => {
      const id = await waiting({ video: '1d' });
      await openJob(`${id}-media`);
      expect(await approve(id)).toMatchObject({
        ok: false,
        error: expect.stringContaining('media_still_processing:'),
      });
      expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
        ok: true,
      });
      expect(await statusOf(id)).toBe('approved');
      const entry = `SELECT VALUE currentStatus.skippedMediaWait FROM ONLY type::record('story', $id)`;
      expect(await rows(admin, entry, { id })).toEqual([true]);
      expect(await rows(pat, entry, { id })).toEqual([]);
      expect(
        await rows(await t.service('api_public_read'), entry, { id }),
      ).toEqual([]);
    });

    it('is refused when there is nothing to skip, and on any entry but an approval', async () => {
      const id = await waiting({ video: '1d' });
      expect(await approve(id, { skippedMediaWait: true })).toMatchObject({
        ok: false,
        error: expect.stringContaining('status_step: skippedMediaWait'),
      });
      const other = await waiting({ video: '5m' });
      expect(
        await outcome(
          admin,
          `CREATE storyStatusLog CONTENT { story: type::record('story', $id),
             action: 'changesRequested', comment: 'A note', by: user:moderator, staffEmail: 'moderator@heisreal.today',
             skippedMediaWait: true }`,
          { id: other },
        ),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining('status_step: skippedMediaWait'),
      });
      expect(await statusOf(id)).toBe('pending');
      expect(await statusOf(other)).toBe('pending');
    });
  });
});
