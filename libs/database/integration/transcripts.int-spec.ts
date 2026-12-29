import { randomUUID } from 'node:crypto';
import {
  MAX_CAPTIONS_CHARS,
  MAX_PARAGRAPH_CHARS,
  MAX_PARAGRAPHS,
  MAX_TRANSCRIPT_CHARS,
  MIN_FULL_PARAGRAPH_CHARS,
} from '@heisreal/contracts/transcript';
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
import {
  draft,
  edit,
  ERASE,
  grantUpload,
  loadApproval,
  processed,
  submit,
} from './support/world';

/**
 * A story file's transcript (TC1, TC3, TC4, TC5, TC8, TC21): the shape the database keeps, who may
 * write and read it, the transcribe job a story sent for review gets once its file is ready, and
 * the story's search words.
 */
describe('a story file’s transcript', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let admin: Surreal;
  let workflow: Surreal;
  let housekeeping: Surreal;
  let publicRead: Surreal;
  let pat: Surreal;
  let n = 0;

  const TRANSCRIPT = [
    { startMs: 0, text: 'I grew up in a small town near the sea.' },
    { startMs: 4210, text: 'Then one winter everything changed.' },
  ];

  /** A video story of pat's with its upload: the story's id and the video's. */
  const videoStory = async () => {
    const story = `trn_${++n}`;
    const video = randomUUID();
    await draft(pat, story, { primaryFormat: 'video', body: undefined });
    expect(
      await grantUpload(apiUser, { video, story, person: 'pat', version: 1 }),
    ).toMatchObject({ ok: true });
    return { story, video };
  };

  /** A published video story: sent, processed and approved. */
  const publishedStory = async () => {
    const s = await videoStory();
    await submit(pat, s.story);
    await processed(workflow, s.story, { transcribed: false });
    await loadApproval(migrator, s.story);
    return s;
  };

  const write = (db: Surreal, video: string, transcript: unknown) =>
    outcome(
      db,
      `UPDATE type::record('storyFile', $video) SET transcript = $transcript RETURN NONE`,
      { video, transcript },
    );
  /** The file's transcript as stored (undefined: none). */
  const stored = async (video: string) =>
    (
      await run(
        migrator,
        `SELECT VALUE transcript FROM ONLY type::record('storyFile', $video)`,
        { video },
      )
    ).at(-1) ?? undefined;

  /** The result writer's applied check of the file: ready, with checkedAt moved. */
  const checkedReady = (video: string) =>
    run(
      workflow,
      `UPDATE type::record('storyFile', $video) SET processing = 'ready', width = 1080,
         height = 1920, lengthSeconds = 60, thumbnailPath = $video + '/thumbnail.jpg', checkedAt = time::now() RETURN NONE`,
      { video },
    );
  const transcribeJobs = (video: string) =>
    rows<{ reasons: string[]; doneAt?: string }>(
      migrator,
      `SELECT reasons, doneAt FROM mediaJob
       WHERE file = type::record('storyFile', $video) AND kind = 'transcribe'`,
      { video },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    admin = await t.service('api_admin');
    workflow = await t.service('workflow');
    housekeeping = await t.service('housekeeping');
    publicRead = await t.service('api_public_read');
    await createPeople(t, { pat: 'user_pat', sam: 'user_sam' });
    await trustSubmitters(t, 'pat');
    await run(
      migrator,
      `UPDATE submitterLimits:pat SET openDraftsMax = 100, uploadRequestsPerHour = 100,
         uploadsPer7Days = 100`,
    );
    pat = await t.person('user_pat');
    await agreeAll(pat);
  });
  afterAll(() => t?.close());

  describe('its shape', () => {
    let video: string;
    beforeAll(async () => {
      ({ video } = await videoStory());
    });

    it('keeps a list of paragraphs, each its start in whole milliseconds and its text (REQ-TRN-007)', async () => {
      expect(await write(workflow, video, TRANSCRIPT)).toMatchObject({
        ok: true,
      });
      expect(await stored(video)).toEqual(TRANSCRIPT);
    });

    const p = (startMs: unknown, text: unknown = 'Words.') => ({
      startMs,
      text,
    });
    const long = (chars: number) => 'a'.repeat(chars);
    /** `count` paragraphs of `chars` characters each, a second apart. */
    const many = (count: number, chars: number) =>
      Array.from({ length: count }, (_, i) => p(i * 1000, long(chars)));
    it.each([
      ['an empty list', []],
      ['a paragraph with another key', [{ ...p(0), speaker: 'A' }]],
      ['a paragraph without its text', [{ startMs: 0 }]],
      ['a start with a fraction', [p(1.5)]],
      ['a negative start', [p(-1)]],
      ['a start as text', [p('0')]],
      ['starts out of order', [p(5000), p(1000)]],
      ['the same start twice', [p(1000), p(1000, 'Again.')]],
      ['empty text', [p(0, '')]],
      ['text over two lines', [p(0, 'One line.\nAnother.')]],
      ['text with a carriage return', [p(0, 'One line.\rAnother.')]],
      ['text that is not a string', [p(0, 42)]],
      ['a paragraph over its limit', [p(0, long(MAX_PARAGRAPH_CHARS + 1))]],
      [
        'more text than a transcript holds',
        many(
          Math.ceil((MAX_TRANSCRIPT_CHARS + 1) / MAX_PARAGRAPH_CHARS),
          MAX_PARAGRAPH_CHARS,
        ),
      ],
      ['more paragraphs than a transcript holds', many(MAX_PARAGRAPHS + 1, 1)],
    ])('refuses %s (REQ-TRN-007)', async (_why, transcript) => {
      const before = await stored(video);
      const result = await write(workflow, video, transcript);
      expect(result.ok).toBe(false);
      expect(await stored(video)).toEqual(before);
    });

    it('refuses a start written as a float, even with no fraction (REQ-TRN-007)', async () => {
      // SurrealDB keeps `1.0` as a float: refused, so a stored start is always an int.
      const result = await outcome(
        workflow,
        `UPDATE type::record('storyFile', $video) SET transcript = [{ startMs: 1.0f, text: 'A.' }]`,
        { video },
      );
      expect(result.ok).toBe(false);
    });

    it('holds the largest transcript the limits allow, and its paragraph count follows from them (REQ-TRN-007)', async () => {
      // Every paragraph but the last at the fewest characters REQ-TRN-005 lets it have.
      const full = Array.from({ length: MAX_PARAGRAPHS }, (_, i) =>
        p(i * 1000, long(MIN_FULL_PARAGRAPH_CHARS)),
      );
      const used = (MAX_PARAGRAPHS - 1) * MIN_FULL_PARAGRAPH_CHARS;
      full[MAX_PARAGRAPHS - 1] = p(
        (MAX_PARAGRAPHS - 1) * 1000,
        long(MAX_TRANSCRIPT_CHARS - used),
      );
      expect(MAX_TRANSCRIPT_CHARS - used).toBeGreaterThanOrEqual(1);
      expect(await write(workflow, video, full)).toMatchObject({ ok: true });
      // One more full paragraph would be over the character limit too.
      expect(used + MIN_FULL_PARAGRAPH_CHARS).toBeGreaterThan(
        MAX_TRANSCRIPT_CHARS,
      );
      expect(await write(workflow, video, TRANSCRIPT)).toMatchObject({
        ok: true,
      });
    });
  });

  describe('who writes it', () => {
    it('only the result writer: the person, api-user, api-admin and housekeeping change nothing (REQ-TRN-011)', async () => {
      const { video } = await videoStory();
      await write(workflow, video, TRANSCRIPT);
      const other = [{ startMs: 0, text: 'Someone else’s words.' }];
      for (const db of [pat, apiUser, admin, housekeeping]) {
        await write(db, video, other);
        await outcome(
          db,
          `UPDATE type::record('storyFile', $video) SET transcript[0].text = 'Edited.',
             transcript[0].startMs = 7 RETURN NONE`,
          { video },
        );
        await outcome(
          db,
          `UPDATE type::record('storyFile', $video) SET transcript = NONE RETURN NONE`,
          { video },
        );
      }
      expect(await stored(video)).toEqual(TRANSCRIPT);
    });

    it('nobody sets it when a file’s row is made (REQ-TRN-011)', async () => {
      const story = `trn_${++n}`;
      const video = randomUUID();
      await draft(pat, story, { primaryFormat: 'video', body: undefined });
      await outcome(
        apiUser,
        `CREATE type::record('storyFile', $video) CONTENT {
           story: type::record('story', $story), person: user:pat, format: 'video',
           contentType: 'video/mp4', sizeBytes: 1000000, durationSeconds: 60, storyVersion: 1,
           transcript: $transcript
         } RETURN NONE`,
        { video, story, transcript: TRANSCRIPT },
      );
      expect(await stored(video)).toBeUndefined();
    });
  });

  describe('who reads it', () => {
    it('everyone, while a published story uses the file; the owner and the services always (REQ-TRN-012, REQ-ACS-011, REQ-ACS-012)', async () => {
      const { story, video } = await publishedStory();
      await write(workflow, video, TRANSCRIPT);
      const read = async (db: Surreal) =>
        (
          await rows(
            db,
            `SELECT VALUE transcript FROM type::record('storyFile', $video)`,
            { video },
          )
        )[0];
      const sam = await t.person('user_sam');
      for (const db of [publicRead, sam, pat, apiUser, workflow]) {
        expect(await read(db)).toEqual(TRANSCRIPT);
      }
      // Taken down to edit: no longer public, still the owner's.
      await edit(pat, story);
      for (const db of [publicRead, sam]) {
        expect(await read(db)).toBeUndefined();
      }
      expect(await read(pat)).toEqual(TRANSCRIPT);
    });
  });

  describe('its captions (TC13, TC16)', () => {
    const CAPTIONS = {
      language: 'en',
      vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.900\num, I grew up by the sea.\n',
    };
    const writeCaptions = (db: Surreal, video: string, captions: unknown) =>
      outcome(
        db,
        `UPDATE type::record('storyFile', $video) SET captions = $captions RETURN NONE`,
        { video, captions },
      );
    const storedCaptions = async (video: string) =>
      (
        await run(
          migrator,
          `SELECT VALUE captions FROM ONLY type::record('storyFile', $video)`,
          { video },
        )
      ).at(-1) ?? undefined;

    it('keeps one language and its WebVTT file, up to the contract’s limit, and refuses any other shape (REQ-TRN-013)', async () => {
      const { video } = await videoStory();
      expect(await writeCaptions(workflow, video, CAPTIONS)).toMatchObject({
        ok: true,
      });
      expect(await storedCaptions(video)).toEqual(CAPTIONS);
      const longest = {
        language: 'fil',
        vtt: 'WEBVTT' + 'x'.repeat(MAX_CAPTIONS_CHARS - 6),
      };
      expect(await writeCaptions(workflow, video, longest)).toMatchObject({
        ok: true,
      });
      for (const wrong of [
        { ...longest, vtt: longest.vtt + 'x' },
        { language: 'EN', vtt: CAPTIONS.vtt },
        { language: 'english', vtt: CAPTIONS.vtt },
        { language: 'en', vtt: '1\n00:00:00,000 --> 00:00:01,000\n' },
        { language: 'en' },
        { ...CAPTIONS, label: 'English' },
      ]) {
        expect(await writeCaptions(workflow, video, wrong)).toMatchObject({
          ok: false,
        });
      }
      expect(await storedCaptions(video)).toEqual(longest);
    });

    it('only the result writer writes them (REQ-TRN-013)', async () => {
      const { video } = await videoStory();
      await writeCaptions(workflow, video, CAPTIONS);
      const other = { language: 'de', vtt: 'WEBVTT\n' };
      for (const db of [pat, apiUser, admin, housekeeping]) {
        await writeCaptions(db, video, other);
        await writeCaptions(db, video, undefined);
      }
      expect(await storedCaptions(video)).toEqual(CAPTIONS);
    });

    it('only our services read them, even while a published story uses the file; never the public or the owner (REQ-TRN-021)', async () => {
      const { video } = await publishedStory();
      await writeCaptions(workflow, video, CAPTIONS);
      const read = async (db: Surreal) =>
        (
          await rows(
            db,
            `SELECT captions, transcript FROM type::record('storyFile', $video)`,
            { video },
          )
        )[0];
      const sam = await t.person('user_sam');
      for (const db of [publicRead, sam, pat, apiUser]) {
        expect(await read(db)).not.toHaveProperty('captions');
      }
      for (const db of [admin, workflow, housekeeping]) {
        expect((await read(db))?.['captions']).toEqual(CAPTIONS);
      }
    });
  });

  describe('the user API’s own login', () => {
    const CAPTIONS = {
      language: 'en',
      vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.900\nI grew up by the sea.\n',
    };
    /** A video story sent for review, its file processed with a transcript and captions. */
    const waitingStory = async () => {
      const s = await videoStory();
      await submit(pat, s.story);
      await processed(workflow, s.story, { transcribed: false });
      await run(
        workflow,
        `UPDATE type::record('storyFile', $video) SET transcript = $transcript,
           captions = $captions RETURN NONE`,
        { video: s.video, transcript: TRANSCRIPT, captions: CAPTIONS },
      );
      return s;
    };
    /** What api-user's login reads of the file: the whole row, and the paragraphs' texts. */
    const readAsApiUser = async (video: string) => {
      const [row] = await rows(
        apiUser,
        `SELECT * FROM type::record('storyFile', $video)`,
        { video },
      );
      const [texts] = await rows(
        apiUser,
        `SELECT VALUE transcript.*.text FROM type::record('storyFile', $video)`,
        { video },
      );
      return { row, texts };
    };
    /** The file's transcript and captions as stored, read by a system user. */
    const kept = async (video: string) =>
      (
        await rows(
          migrator,
          `SELECT transcript, captions FROM type::record('storyFile', $video)`,
          { video },
        )
      )[0];

    it('reads a file’s transcript only while a published story uses it, as everyone does (REQ-TRN-012, REQ-ACS-012)', async () => {
      const { story, video } = await waitingStory();
      // Waiting for review: the file's other fields, but not its transcript.
      let seen = await readAsApiUser(video);
      expect(seen.row).toHaveProperty('person');
      expect(seen.row).not.toHaveProperty('transcript');
      expect(seen.texts ?? []).toEqual([]);

      await loadApproval(migrator, story);
      seen = await readAsApiUser(video);
      expect(seen.row?.['transcript']).toEqual(TRANSCRIPT);
      expect(seen.texts).toEqual(TRANSCRIPT.map((p) => p.text));

      // Taken back to edit: no longer published.
      await edit(pat, story);
      seen = await readAsApiUser(video);
      expect(seen.row).toHaveProperty('person');
      expect(seen.row).not.toHaveProperty('transcript');
      expect(seen.texts ?? []).toEqual([]);
      expect(await kept(video)).toMatchObject({ transcript: TRANSCRIPT });
    });

    it('never reads a file’s captions: waiting for review, published or taken back to edit (REQ-TRN-021)', async () => {
      const { story, video } = await waitingStory();
      const captionsSeen = async () => {
        const [row] = await rows(
          apiUser,
          `SELECT captions, captions.language AS language, captions.vtt AS vtt
           FROM type::record('storyFile', $video)`,
          { video },
        );
        return [row?.['captions'], row?.['language'], row?.['vtt']];
      };
      expect(await captionsSeen()).toEqual([undefined, undefined, undefined]);
      await loadApproval(migrator, story);
      expect(await captionsSeen()).toEqual([undefined, undefined, undefined]);
      await edit(pat, story);
      expect(await captionsSeen()).toEqual([undefined, undefined, undefined]);
      expect(await kept(video)).toMatchObject({ captions: CAPTIONS });
    });

    it('updating a file it can’t read the transcript of leaves the transcript and captions as they were (REQ-TRN-011, REQ-TRN-013)', async () => {
      const { story, video } = await waitingStory();
      await edit(pat, story);
      // A resumed upload renews the row on api-user's login (fn::upload::renew).
      const [renewed] = await run(
        apiUser,
        `RETURN fn::upload::renew(type::record('story', $story), user:pat, $video)`,
        { story, video },
      );
      expect(renewed).toBeTruthy();
      expect(await kept(video)).toEqual({
        transcript: TRANSCRIPT,
        captions: CAPTIONS,
      });
    });
  });

  describe('the transcribe job', () => {
    it('opens once a story sent for review has its file ready, and only then (REQ-TRN-010)', async () => {
      const { story, video } = await videoStory();
      // Bunny finished before the person sent it: no transcript for a draft.
      await checkedReady(video);
      expect(await transcribeJobs(video)).toEqual([]);
      await submit(pat, story);
      await checkedReady(video);
      expect(await transcribeJobs(video)).toEqual([{ reasons: ['submitted'] }]);
      // Another check while it is open adds nothing.
      await checkedReady(video);
      expect(await transcribeJobs(video)).toHaveLength(1);
    });

    it('doesn’t open for a file that has its transcript, or one not ready (REQ-TRN-010)', async () => {
      const done = await videoStory();
      await write(workflow, done.video, TRANSCRIPT);
      await submit(pat, done.story);
      await checkedReady(done.video);
      expect(await transcribeJobs(done.video)).toEqual([]);

      const encoding = await videoStory();
      await submit(pat, encoding.story);
      await run(
        workflow,
        `UPDATE type::record('storyFile', $video) SET processing = 'processing',
           checkedAt = time::now() RETURN NONE`,
        { video: encoding.video },
      );
      expect(await transcribeJobs(encoding.video)).toEqual([]);
    });

    it('isn’t “a problem on our side” in the moderators’ list when it gives up', async () => {
      const { story, video } = await videoStory();
      await submit(pat, story);
      await processed(workflow, story, { transcribed: false });
      await checkedReady(video);
      expect(await transcribeJobs(video)).toEqual([{ reasons: ['submitted'] }]);
      await run(
        workflow,
        `UPDATE mediaJob SET doneAt = time::now(), outcome = 'gave_up', errorType = 'worker_error'
         WHERE file = type::record('storyFile', $video) AND kind = 'transcribe'`,
        { video },
      );
      expect(
        (
          await rows(
            admin,
            `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
            { video },
          )
        )[0],
      ).toEqual({ retry: false, ours: false, unanswered: false });
    });
  });

  describe('search', () => {
    const found = (word: string) =>
      rows<string>(
        publicRead,
        `SELECT VALUE record::id(story) FROM storySearch WHERE searchText @1@ $word`,
        { word },
      );

    it('finds a published story by its transcript’s words once it is written, and not after its file changes (REQ-TRN-016, REQ-BRW-033)', async () => {
      const { story, video } = await publishedStory();
      expect(await found('lighthouse')).toEqual([]);
      await write(workflow, video, [
        { startMs: 0, text: 'I sat by the lighthouse every night.' },
      ]);
      expect(await found('lighthouse')).toEqual([story]);
      // The story's text is still found too, and no time is among the words.
      expect(await found('story')).toContain(story);
      const [text] = await rows<string>(
        migrator,
        `SELECT VALUE searchText FROM ONLY type::record('storySearch', $story)`,
        { story },
      );
      expect(text).toMatch(/lighthouse every night\.$/);
      expect(text).not.toContain('startMs');

      // The person sends a new video: the old file's words go with it.
      await edit(pat, story);
      const next = randomUUID();
      const [version] = await rows<number>(
        migrator,
        `SELECT VALUE version FROM ONLY type::record('story', $story)`,
        { story },
      );
      expect(
        await grantUpload(apiUser, {
          video: next,
          story,
          person: 'pat',
          version,
        }),
      ).toMatchObject({ ok: true });
      await submit(pat, story);
      await processed(workflow, story);
      await loadApproval(migrator, story);
      expect(await found('story')).toContain(story);
      expect(await found('lighthouse')).toEqual([]);
    });

    it('a transcript written while the story isn’t published reaches search when it is (REQ-TRN-016)', async () => {
      const { story, video } = await videoStory();
      await submit(pat, story);
      await processed(workflow, story);
      await write(workflow, video, [
        { startMs: 0, text: 'The harbour was quiet that morning.' },
      ]);
      expect(await found('harbour')).toEqual([]);
      await loadApproval(migrator, story);
      expect(await found('harbour')).toEqual([story]);
    });
  });

  it('goes with the person’s files when their account is erased (REQ-DAT-037)', async () => {
    await createPeople(t, { kit: 'user_kit' });
    await trustSubmitters(t, 'kit');
    const kit = await t.person('user_kit');
    await agreeAll(kit);
    const video = randomUUID();
    await draft(kit, 'trn_kit', { primaryFormat: 'video', body: undefined });
    expect(
      await grantUpload(apiUser, {
        video,
        story: 'trn_kit',
        person: 'kit',
        version: 1,
      }),
    ).toMatchObject({ ok: true });
    await write(workflow, video, TRANSCRIPT);
    expect(await stored(video)).toEqual(TRANSCRIPT);
    await run(apiUser, ERASE, {
      clerkUserId: 'user_kit',
      reason: 'clerk_user_deleted',
    });
    expect(
      await rows(migrator, `SELECT id FROM type::record('storyFile', $video)`, {
        video,
      }),
    ).toEqual([]);
  });
});
