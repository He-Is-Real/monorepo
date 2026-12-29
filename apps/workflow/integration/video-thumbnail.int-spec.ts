import { randomUUID } from 'node:crypto';
import {
  agreeAll,
  createPeople,
  draft,
  edit,
  grantImage,
  grantUpload,
  loadApproval,
  MADE_UP_TRANSCRIPT,
  rows,
  submit,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import type { Surreal } from 'surrealdb';
import { BunnyLibrary } from '../src/app/bunny';
import { answerReady } from '../src/app/media-jobs';

const LIBRARY = '424242';
const IMAGES_HOST = 'images.example.b-cdn.net';
const FRAME = 'thumbnail_1.jpg';

/**
 * Bunny's thumbnail calls in memory. Each picture set gets a new file name, as at Bunny. `mode`:
 * takes it, refuses it, says yes but keeps the old one, or takes it and then fails the read-back.
 * `whileSetting` runs while Bunny works on a set call.
 */
class FakeStream {
  names = new Map<string, string>();
  sources: string[] = [];
  reads = 0;
  mode: 'take' | 'refuse' | 'ignore' | 'lose' = 'take';
  whileSetting?: () => Promise<void>;
  private readFails = false;

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const [id, action] = url.pathname
      .replace(`/library/${LIBRARY}/videos/`, '')
      .split('/');
    if (action === 'storage') {
      return Response.json({ success: true, data: { originals: 1000 } });
    }
    if (action === 'thumbnail') {
      this.sources.push(url.searchParams.get('thumbnailUrl') ?? '');
      await this.whileSetting?.();
      if (this.mode === 'refuse') return Response.json({}, { status: 500 });
      if (this.mode !== 'ignore') {
        this.names.set(id, `thumbnail_${randomUUID().slice(0, 8)}.jpg`);
      }
      this.readFails = this.mode === 'lose';
      return Response.json({});
    }
    this.reads++;
    if (this.readFails) {
      this.readFails = false;
      return Response.json({}, { status: 503 });
    }
    return Response.json({ guid: id, thumbnailFileName: this.name(id) });
  };
  name(id: string) {
    return this.names.get(id) ?? 'thumbnail.jpg';
  }
  /** The pictures Bunny was told to show: our paths, or its own frame's name. */
  get pictures() {
    return this.sources.map((s) =>
      URL.canParse(s) ? new URL(s).pathname.slice(1) : s,
    );
  }
}

/** The thumbnail Bunny shows for a sent story's video, set by the result writer (TL2). */
describe('a video’s own thumbnail', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let workflow: Surreal;
  let publicRead: Surreal;
  let pat: Surreal;
  let stream: FakeStream;
  let bunny: BunnyLibrary;
  let n = 0;
  let clock = Date.parse('2026-12-01T10:00:00Z');

  const one = async <T>(sql: string, vars: Record<string, unknown>) =>
    (await rows<T>(migrator, sql, vars))[0];
  const versionOf = (story: string) =>
    one<number>(
      `SELECT VALUE version FROM ONLY type::record('story', $story)`,
      { story },
    );
  const upload = async (story: string) => {
    const video = randomUUID();
    expect(
      await grantUpload(apiUser, {
        video,
        story,
        person: 'pat',
        version: await versionOf(story),
        format: 'video',
      }),
    ).toMatchObject({ ok: true });
    return video;
  };
  const newStory = async () => {
    const story = `thumb_${++n}`;
    await draft(pat, story, { primaryFormat: 'video', body: undefined });
    return { story, video: await upload(story) };
  };
  const pictureOf = async (story: string) =>
    (await one<string | null>(
      `SELECT VALUE IF image != NONE { <string> record::id(image.file) }
         FROM ONLY type::record('story', $story)`,
      { story },
    )) ?? null;
  /** The person adds a thumbnail, or puts another in its place; it passes its check at submit. */
  const addPicture = async (story: string) => {
    const name = (++n).toString(16).padStart(32, '0');
    expect(
      await grantImage(apiUser, {
        story,
        person: 'pat',
        version: await versionOf(story),
        name,
        expectedImage: await pictureOf(story),
      }),
    ).toMatchObject({ ok: true });
    const path = `stories/${story}/${name}.webp`;
    await rows(
      migrator,
      `UPDATE type::record('storyFile', $path) SET processing = 'ready' RETURN NONE`,
      { path },
    );
    return path;
  };
  const removePicture = (story: string) =>
    rows(pat, `UPDATE type::record('story', $story) SET image = NONE`, {
      story,
    });
  /** The file's check job, opened or joined as Bunny's notice does. */
  const notice = async (video: string) =>
    (
      await rows<{ job: string }>(
        apiUser,
        `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
        { video },
      )
    )[0].job;
  /** The worker finds the video ready: the answer to its check job. */
  const ready = async (
    story: string,
    video: string,
    {
      job,
      seconds = 60,
      db = workflow,
    }: { job?: string; seconds?: number; db?: Surreal } = {},
  ) =>
    answerReady(
      db,
      bunny,
      job ?? (await notice(video)),
      video,
      {
        outcome: 'ready',
        title: story,
        width: 1080,
        height: 1920,
        lengthSeconds: seconds,
        thumbnailFileName: stream.name(video),
      },
      new Date((clock += 1000)).toISOString(),
    );
  const file = (video: string) =>
    one<Record<string, unknown>>(
      `SELECT processing, thumbnailPath AS path,
         IF thumbnailOf != NONE { <string> record::id(thumbnailOf) } AS of
       FROM ONLY type::record('storyFile', $video)`,
      { video },
    );
  const job = (id: string) =>
    one<Record<string, unknown>>(
      `SELECT failures, lastError, outcome FROM ONLY type::record('mediaJob', $id)`,
      { id },
    );
  const approvalProblem = async (story: string) =>
    (await one<string | null>(
      `SELECT VALUE fn::story::approval_problem($this) FROM ONLY type::record('story', $story)`,
      { story },
    )) ?? null;
  const applied = { outcome: 'applied' };

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    workflow = await t.service('workflow');
    publicRead = await t.service('api_public_read');
    await createPeople(t, { pat: 'user_pat', moderator: 'user_mod' });
    await trustSubmitters(t, 'pat');
    await rows(
      migrator,
      `UPDATE submitterLimits:pat SET openDraftsMax = 100, uploadRequestsPerHour = 100,
         uploadsPer7Days = 100`,
    );
    pat = await t.person('user_pat');
    await agreeAll(pat);
  });
  beforeEach(() => {
    stream = new FakeStream();
    bunny = new BunnyLibrary(
      {
        libraryId: LIBRARY,
        imagesCdnHost: IMAGES_HOST,
        soundCdnHost: 'sound.example.b-cdn.net',
        libraryKey: async () => 'library-key',
        imagesTokenKey: async () => 'images-key',
        soundTokenKey: async () => 'sound-key',
      },
      (input, init) => stream.fetch(input, init),
    );
  });
  afterAll(() => t?.close());

  it('sent before the video is processed: once it is ready, Bunny shows the thumbnail, and only then can the story be approved (REQ-SHR-094, REQ-SHR-182)', async () => {
    const { story, video } = await newStory();
    const path = await addPicture(story);
    await submit(pat, story);
    expect(await approvalProblem(story)).toContain('media_not_ready');

    const before = Date.now();
    expect(await ready(story, video)).toMatchObject(applied);
    expect(stream.pictures).toEqual([path]);
    const link = new URL(stream.sources[0]);
    expect(link.host).toBe(IMAGES_HOST);
    expect(link.searchParams.get('token')).toBeTruthy();
    // For this call only: it ends within 16 seconds (rounded up to the second).
    const ends = Number(link.searchParams.get('expires')) * 1000;
    expect(ends).toBeGreaterThanOrEqual(before + 14_000);
    expect(ends).toBeLessThanOrEqual(Date.now() + 16_000);
    expect(await file(video)).toEqual({
      processing: 'ready',
      of: path,
      path: `${video}/${stream.name(video)}`,
    });
    expect(stream.name(video)).not.toBe('thumbnail.jpg');
    expect(await approvalProblem(story)).toBeNull();
  });

  it('with no thumbnail, Bunny is asked nothing and its own frame is recorded (REQ-SHR-094)', async () => {
    const { story, video } = await newStory();
    await submit(pat, story);
    expect(await ready(story, video)).toMatchObject(applied);
    expect(stream.sources).toEqual([]);
    expect(stream.reads).toBe(0);
    expect(await file(video)).toEqual({
      processing: 'ready',
      path: `${video}/thumbnail.jpg`,
    });
    expect(await approvalProblem(story)).toBeNull();
  });

  it.each([true, false])(
    'sent after the video is processed: nothing happens for the draft, and the check that sending opens does it (thumbnail: %s) (REQ-SHR-094)',
    async (own) => {
      const { story, video } = await newStory();
      const path = own ? await addPicture(story) : undefined;
      expect(await ready(story, video)).toMatchObject(applied);
      expect(stream.reads + stream.sources.length).toBe(0);
      expect(await file(video)).toEqual({ processing: 'ready' });

      await submit(pat, story);
      expect(await approvalProblem(story)).toContain('media_not_ready');
      expect(await ready(story, video)).toMatchObject(applied);
      expect(stream.pictures).toEqual(own ? [path] : []);
      expect(await file(video)).toEqual({
        processing: 'ready',
        path: `${video}/${stream.name(video)}`,
        ...(own ? { of: path } : {}),
      });
      expect(await approvalProblem(story)).toBeNull();
    },
  );

  it('taken off, or changed, and sent again before processing ends: only the last choice reaches Bunny (REQ-SHR-094)', async () => {
    const off = await newStory();
    await addPicture(off.story);
    await submit(pat, off.story);
    await edit(pat, off.story);
    await removePicture(off.story);
    await submit(pat, off.story);
    expect(await ready(off.story, off.video)).toMatchObject(applied);
    expect(stream.pictures).toEqual([]);
    expect(await approvalProblem(off.story)).toBeNull();

    const changed = await newStory();
    await addPicture(changed.story);
    await submit(pat, changed.story);
    await edit(pat, changed.story);
    const second = await addPicture(changed.story);
    await submit(pat, changed.story);
    expect(await ready(changed.story, changed.video)).toMatchObject(applied);
    expect(stream.pictures).toEqual([second]);
    expect(await file(changed.video)).toMatchObject({ of: second });
  });

  it('taken off after Bunny showed it, and sent again: Bunny’s own frame comes back (REQ-SHR-094)', async () => {
    const { story, video } = await newStory();
    const path = await addPicture(story);
    await submit(pat, story);
    await ready(story, video);
    await edit(pat, story);
    await removePicture(story);
    // A check while it is being edited leaves the picture alone.
    expect(await ready(story, video)).toMatchObject(applied);
    expect(stream.pictures).toEqual([path]);

    await submit(pat, story);
    expect(await ready(story, video)).toMatchObject(applied);
    expect(stream.pictures).toEqual([path, FRAME]);
    expect(await file(video)).toEqual({
      processing: 'ready',
      path: `${video}/${stream.name(video)}`,
    });
    expect(await approvalProblem(story)).toBeNull();
  });

  it('changed while the writer talks to Bunny: the old one is never recorded, and the job is tried again with the new one (REQ-SHR-094)', async () => {
    const { story, video } = await newStory();
    const first = await addPicture(story);
    await submit(pat, story);
    const id = await notice(video);
    let second = '';
    stream.whileSetting = async () => {
      stream.whileSetting = undefined;
      await edit(pat, story);
      second = await addPicture(story);
      await submit(pat, story);
    };
    expect(await ready(story, video, { job: id })).toEqual({ retry: true });
    expect(await file(video)).toEqual({});
    expect(await job(id)).toEqual({ failures: 0 });

    expect(await ready(story, video, { job: id })).toMatchObject(applied);
    expect(stream.pictures).toEqual([first, second]);
    expect(await file(video)).toMatchObject({ of: second });
  });

  it('another video uploaded while the writer talks to Bunny: nothing is recorded for the old one (REQ-SHR-094)', async () => {
    const { story, video } = await newStory();
    await addPicture(story);
    await submit(pat, story);
    stream.whileSetting = async () => {
      await edit(pat, story);
      await upload(story);
    };
    expect(await ready(story, video)).toMatchObject({ outcome: 'gone' });
    expect(await file(video)).toEqual({});
  });

  it.each([
    ['refuse', 'bunny_unreachable'],
    ['ignore', 'bunny_picture_not_shown'],
    ['lose', 'bunny_unreachable'],
  ] as const)(
    'Bunny fails (%s), then works: a failure of the job, never a send-back, and the next try sets it (REQ-SHR-183)',
    async (mode, lastError) => {
      const { story, video } = await newStory();
      const path = await addPicture(story);
      await submit(pat, story);
      const id = await notice(video);
      stream.mode = mode;
      expect(await ready(story, video, { job: id })).toEqual({ retry: true });
      expect(await job(id)).toEqual({ failures: 1, lastError });
      expect(await file(video)).toEqual({});
      expect(
        await one(
          `SELECT VALUE fn::story::status_of($this) FROM ONLY type::record('story', $story)`,
          { story },
        ),
      ).toBe('pending');

      stream.mode = 'take';
      expect(await ready(story, video, { job: id })).toMatchObject(applied);
      expect(stream.pictures).toEqual([path, path]);
      expect(await file(video)).toMatchObject({
        processing: 'ready',
        of: path,
        path: `${video}/${stream.name(video)}`,
      });
    },
  );

  it.each(['changed', 'taken off', 'video replaced'] as const)(
    'Bunny fails over a picture the story no longer wants (%s): no try is used up, and the job goes on with what it wants now (REQ-SHR-185)',
    async (how) => {
      const { story, video } = await newStory();
      const first = await addPicture(story);
      await submit(pat, story);
      const id = await notice(video);
      let second: string | undefined;
      stream.mode = 'refuse';
      stream.whileSetting = async () => {
        stream.whileSetting = undefined;
        await edit(pat, story);
        if (how === 'changed') second = await addPicture(story);
        else if (how === 'taken off') await removePicture(story);
        else await upload(story);
        await submit(pat, story);
      };
      expect(await ready(story, video, { job: id })).toEqual({ retry: true });
      expect(await job(id)).toEqual({ failures: 0 });

      stream.mode = 'take';
      expect(await ready(story, video, { job: id })).toMatchObject({
        outcome: how === 'video replaced' ? 'gone' : 'applied',
      });
      expect(stream.pictures).toEqual(second ? [first, second] : [first]);
    },
  );

  it('Bunny fails to bring its own frame back: that counts as a failure of the job (REQ-SHR-183)', async () => {
    const { story, video } = await newStory();
    await addPicture(story);
    await submit(pat, story);
    await ready(story, video);
    await edit(pat, story);
    await removePicture(story);
    await submit(pat, story);
    const id = await notice(video);
    stream.mode = 'refuse';
    expect(await ready(story, video, { job: id })).toEqual({ retry: true });
    expect(stream.pictures.at(-1)).toBe(FRAME);
    expect(await job(id)).toEqual({
      failures: 1,
      lastError: 'bunny_unreachable',
    });
  });

  it('the picture changes just as its failure is written: that failure is not counted either (REQ-SHR-185)', async () => {
    const { story, video } = await newStory();
    await addPicture(story);
    await submit(pat, story);
    const id = await notice(video);
    stream.mode = 'refuse';
    let second = '';
    const db = {
      query: (sql: string, vars?: Record<string, unknown>) => ({
        json: () => ({
          responses: async () => {
            if (!second && sql.includes('failures = $n')) {
              await edit(pat, story);
              second = await addPicture(story);
              await submit(pat, story);
            }
            return workflow.query(sql, vars).json().responses();
          },
        }),
      }),
    } as unknown as Surreal;
    expect(await ready(story, video, { job: id, db })).toEqual({ retry: true });
    expect(second).not.toBe('');
    expect(await job(id)).toEqual({ failures: 0 });
  });

  it('a job gives up after the third failure, and a later check sets the thumbnail (REQ-SHR-183)', async () => {
    const { story, video } = await newStory();
    const path = await addPicture(story);
    await submit(pat, story);
    const id = await notice(video);
    stream.mode = 'refuse';
    await ready(story, video, { job: id });
    await ready(story, video, { job: id });
    expect(await ready(story, video, { job: id })).toEqual({
      retry: false,
      outcome: 'gave_up',
    });
    expect(await approvalProblem(story)).toContain('media_not_ready');

    stream.mode = 'take';
    expect(await ready(story, video)).toMatchObject(applied);
    expect(await file(video)).toMatchObject({ of: path });
  });

  it('a published story checked again changes nothing, and the same notice twice asks Bunny once (REQ-SHR-094)', async () => {
    const { story, video } = await newStory();
    const path = await addPicture(story);
    await submit(pat, story);
    const id = await notice(video);
    await ready(story, video, { job: id });
    await ready(story, video, { job: id });
    expect(stream.pictures).toEqual([path]);

    await rows(
      workflow,
      `UPDATE type::record('storyFile', $video) SET transcript = $transcript RETURN NONE`,
      { video, transcript: MADE_UP_TRANSCRIPT },
    );
    await loadApproval(migrator, story);
    const before = [await file(video), await versionOf(story)];
    const reads = stream.reads;
    expect(await ready(story, video)).toMatchObject(applied);
    expect([await file(video), await versionOf(story)]).toEqual(before);
    expect(stream.reads).toBe(reads);
    expect(stream.pictures).toEqual([path]);
    expect(
      await rows(
        publicRead,
        `SELECT VALUE id FROM type::record('story', $story)`,
        { story },
      ),
    ).toHaveLength(1);
  });

  it('when Bunny shows a file nobody recorded, the thumbnail is set again (RE-2)', async () => {
    const { story, video } = await newStory();
    const path = await addPicture(story);
    await submit(pat, story);
    await ready(story, video);
    const late = 'thumbnail_0badf00d.jpg';
    stream.names.set(video, late);
    expect(await ready(story, video)).toMatchObject(applied);
    expect(stream.pictures).toEqual([path, path]);
    expect(stream.name(video)).not.toBe(late);
    expect(await file(video)).toMatchObject({
      path: `${video}/${stream.name(video)}`,
    });
  });

  it('a video sent back as too long never reaches Bunny’s thumbnail (REQ-MOD-162)', async () => {
    await rows(
      migrator,
      `UPDATE submitterLimits:pat SET trusted = false, submissionsPer7Days = 100`,
    );
    await rows(
      migrator,
      `UPDATE submissionSettings:current SET mediaMaxSeconds = 900, changedBy = user:moderator`,
    );
    const { story, video } = await newStory();
    await addPicture(story);
    await submit(pat, story);
    expect(await ready(story, video, { seconds: 901 })).toMatchObject(applied);
    expect(await file(video)).toEqual({ processing: 'failed' });
    expect(stream.reads + stream.sources.length).toBe(0);
  });
});
