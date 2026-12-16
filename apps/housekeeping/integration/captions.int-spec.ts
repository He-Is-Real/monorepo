import { randomUUID } from 'node:crypto';
import {
  agreeAll,
  createPeople,
  draft,
  failQueries,
  grantUpload,
  loadApproval,
  processed,
  run,
  statusOf,
  step,
  submit,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import {
  type BunnyCaptions,
  CaptionsCallFailed,
} from '@heisreal/story-cards/captions';
import type { Surreal } from 'surrealdb';
import { captionsAtBunnyTask } from '../src/app/captions';
import type { LibraryVideo, StreamLibrary } from '../src/app/stream';
import type { TaskContext } from '../src/app/tasks';

/** Bunny, in memory: each video's caption languages, read by the list and the caption calls. */
class FakeBunny implements StreamLibrary, BunnyCaptions {
  readonly has = new Map<string, Set<string>>();
  readonly titles = new Map<string, string>();
  readonly uploads: string[] = [];
  readonly deletes: string[] = [];
  down = false;
  /** Bunny's reply about captions is not one we can read. */
  unreadable = false;
  /** Runs while an upload is in flight, before it lands (a request racing the repair). */
  whileUploading: (() => Promise<void>) | null = null;
  on(video: string): string[] {
    return [...(this.has.get(video) ?? [])].sort();
  }
  put(video: string, langs: string[], title = 'story') {
    this.has.set(video, new Set(langs));
    this.titles.set(video, title);
  }
  async list() {
    const videos: LibraryVideo[] = [...this.has.keys()].map((guid) => ({
      guid,
      title: this.titles.get(guid) ?? '',
      created: new Date(),
      collectionId: null,
      captions: this.unreadable ? null : this.on(guid),
    }));
    return { videos, complete: true };
  }
  async delete(): Promise<void> {
    throw new Error('No video is deleted in these tests');
  }
  async listCaptions(video: string) {
    if (this.down) throw new Error('down');
    if (this.unreadable) throw new CaptionsCallFailed('bunny_bad_reply');
    return this.has.has(video) ? this.on(video) : null;
  }
  async addCaptions(video: string, lang: string) {
    if (this.down) throw new Error('down');
    this.uploads.push(`${video} ${lang}`);
    const racing = this.whileUploading;
    this.whileUploading = null;
    await racing?.();
    this.has.get(video)?.add(lang);
  }
  async deleteCaptions(video: string, lang: string) {
    if (this.down) throw new Error('down');
    this.deletes.push(`${video} ${lang}`);
    this.has.get(video)?.delete(lang);
  }
}

const CAPTIONS = {
  language: 'en',
  vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi.\n',
};

/**
 * The nightly repair of captions at Bunny (TC13, TC15 B; REQ-TRN-022), against a real SurrealDB
 * signed in as service:housekeeping: a published story's video has exactly its captions, every
 * other story video none, and a video no story file names is never touched.
 */
describe('housekeeping: captions at Bunny', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  let workflow: Surreal;
  let apiUser: Surreal;
  let pat: Surreal;
  let n = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines: Record<string, any>[] = [];
  const sink: LogSink = { write: (_severity, entry) => lines.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  /** Pat's video story, sent; published unless `published` is false; its video's id. */
  const story = async ({
    published = true,
    captions = CAPTIONS as typeof CAPTIONS | null,
  } = {}) => {
    const id = `hkc_${++n}`;
    const video = randomUUID();
    await draft(pat, id, { primaryFormat: 'video', body: undefined });
    expect(
      await grantUpload(apiUser, {
        video,
        story: id,
        person: 'pat',
        version: 1,
      }),
    ).toMatchObject({ ok: true });
    await submit(pat, id);
    await processed(workflow, id);
    if (published) await loadApproval(migrator, id);
    if (captions) {
      await run(
        workflow,
        `UPDATE type::record('storyFile', $video) SET captions = $captions RETURN NONE`,
        { video, captions },
      );
    }
    return video;
  };
  const sweep = (bunny: FakeBunny, over: Partial<TaskContext> = {}) =>
    captionsAtBunnyTask.run({
      db: housekeeping,
      stream: bunny,
      captions: bunny,
      dryRun: false,
      maxDeletions: 50,
      now: new Date(),
      ...over,
    });

  beforeAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    workflow = await t.service('workflow');
    apiUser = await t.service('api_user');
    await createPeople(t, { pat: 'user_pat' });
    await trustSubmitters(t, 'pat');
    await run(
      migrator,
      `UPDATE submitterLimits:pat SET openDraftsMax = 100, uploadRequestsPerHour = 100,
         uploadsPer7Days = 100`,
    );
    pat = await t.person('user_pat');
    await agreeAll(pat);
  });
  beforeEach(() => {
    lines.length = 0;
  });
  afterEach(() => {
    restoreReads?.();
    restoreReads = null;
  });
  afterAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    await t?.close();
  });

  it('deletes captions a story not published still has, uploads a published story’s missing ones, deletes another language; each repair an ERROR line (REQ-TRN-022)', async () => {
    const bunny = new FakeBunny();
    const missing = await story();
    const otherToo = await story();
    const waiting = await story({ published: false });
    const noCaptions = await story({ captions: null });
    const right = await story();
    const siteVideo = randomUUID();
    bunny.put(missing, []);
    bunny.put(otherToo, ['de', 'en']);
    bunny.put(waiting, ['en']);
    bunny.put(noCaptions, ['en']);
    bunny.put(right, ['en']);
    bunny.put(siteVideo, ['en'], 'Welcome');

    // A dry run only says which.
    const dry = await sweep(bunny, { dryRun: true });
    expect([...dry.selected].sort()).toEqual(
      [missing, otherToo, waiting, noCaptions].sort(),
    );
    expect(bunny.uploads).toEqual([]);

    const result = await sweep(bunny);
    expect([...result.deleted].sort()).toEqual(
      [missing, otherToo, waiting, noCaptions].sort(),
    );
    expect(result.failed).toEqual([]);
    expect(bunny.on(missing)).toEqual(['en']);
    expect(bunny.on(otherToo)).toEqual(['en']);
    expect(bunny.on(waiting)).toEqual([]);
    expect(bunny.on(noCaptions)).toEqual([]);
    expect(bunny.on(right)).toEqual(['en']);
    expect(bunny.on(siteVideo)).toEqual(['en']);
    // Only the missing one is uploaded; the right one is left alone.
    expect(bunny.uploads).toEqual([`${missing} en`]);
    const errors = lines.filter((l) => l['severity'] === 'ERROR');
    expect(errors.map((l) => l['captions']?.video_id).sort()).toEqual(
      [missing, otherToo, waiting, noCaptions].sort(),
    );

    // Put right: the next night finds nothing to do.
    expect((await sweep(bunny)).selected).toEqual([]);
  });

  it('deletes the captions of a deleted story’s video still at Bunny, though its file record is gone (TC19; REQ-TRN-022)', async () => {
    const bunny = new FakeBunny();
    const video = await story();
    // Uploaded today, so the orphan-videos chore leaves the video for another night.
    bunny.put(video, ['en'], '01J0000000000000000000HKC1');
    await run(
      migrator,
      `DELETE (SELECT VALUE story FROM ONLY type::record('storyFile', $video))`,
      { video },
    );
    const result = await sweep(bunny);
    expect(result).toMatchObject({ deleted: [video], failed: [] });
    expect(bunny.on(video)).toEqual([]);
  });

  it('a Hide saved while a repair is uploading leaves nothing at Bunny (REQ-TRN-022)', async () => {
    const bunny = new FakeBunny();
    const missing = await story();
    bunny.put(missing, []);
    const [{ story: id }] = (await run(
      migrator,
      `SELECT VALUE { story: <string> record::id(story) } FROM ONLY type::record('storyFile', $video)`,
      { video: missing },
    )) as unknown as [{ story: string }];
    // A moderator hides the story (Hide finds nothing to delete) before the upload lands.
    const admin = await t.service('api_admin');
    bunny.whileUploading = async () => {
      await step(admin, id, 'hiddenByModerator');
    };
    await sweep(bunny);
    expect(await statusOf(migrator, id)).toBe('hidden');
    expect(bunny.uploads).toEqual([`${missing} en`]);
    expect(bunny.on(missing)).toEqual([]);
  });

  it('a repair that fails is left for the next night, its timings and failure recorded (REQ-TRN-023)', async () => {
    const bunny = new FakeBunny();
    const waiting = await story({ published: false });
    bunny.put(waiting, ['en']);
    bunny.down = true;
    const result = await sweep(bunny);
    expect(result.failed).toEqual([waiting]);
    expect(
      lines.find((l) => l['captions']?.video_id === waiting)?.['captions'],
    ).toMatchObject({
      reason: 'nightly',
      outcome: 'failed',
      duration_ms: expect.any(Number),
      slow: false,
      tries: expect.any(Number),
    });
    bunny.down = false;
    expect((await sweep(bunny)).deleted).toEqual([waiting]);
    expect(bunny.on(waiting)).toEqual([]);
  });

  /** Every read of a file by its video fails from now on. */
  let restoreReads: (() => void) | null = null;
  const failFileReads = () => {
    restoreReads = failQueries(
      housekeeping,
      "type::record('storyFile', $video)",
    );
  };
  const captionLines = (video: string) =>
    lines.filter((l) => l['captions']?.video_id === video);

  it('a story that can’t be read after a repair’s upload has its captions deleted and counts as failed (REQ-TRN-022, REQ-TRN-023)', async () => {
    const bunny = new FakeBunny();
    const missing = await story();
    bunny.put(missing, []);
    bunny.whileUploading = async () => failFileReads();
    const result = await sweep(bunny);
    expect(bunny.uploads).toEqual([`${missing} en`]);
    expect(bunny.on(missing)).toEqual([]);
    expect(result).toMatchObject({ failed: [missing], deleted: [] });
    expect(captionLines(missing).at(-1)).toMatchObject({
      severity: 'WARNING',
      captions: {
        outcome: 'failed',
        failure_code: 'db_unavailable',
        deleted: ['en'],
      },
    });
    // The next night puts them back.
    restoreReads?.();
    expect((await sweep(bunny)).deleted).toEqual([missing]);
    expect(bunny.on(missing)).toEqual(['en']);
  });

  it('a story that can’t be read before its repair is recorded and counts as failed (REQ-TRN-023)', async () => {
    const bunny = new FakeBunny();
    const missing = await story();
    bunny.put(missing, []);
    failFileReads();
    expect(await sweep(bunny)).toMatchObject({
      failed: [missing],
      deleted: [],
    });
    expect(captionLines(missing)).toMatchObject([
      { captions: { outcome: 'failed', failure_code: 'db_unavailable' } },
    ]);
  });

  it('a video whose captions Bunny lists unreadably counts as failed, never as having none (REQ-TRN-023)', async () => {
    const bunny = new FakeBunny();
    const waiting = await story({ published: false });
    bunny.put(waiting, ['en']);
    bunny.unreadable = true;
    expect(await sweep(bunny)).toMatchObject({
      failed: [waiting],
      deleted: [],
    });
    expect(captionLines(waiting)).toMatchObject([
      { captions: { failure_code: 'bunny_bad_reply' } },
    ]);
  });

  it('waits without Bunny’s key', async () => {
    expect(await sweep(new FakeBunny(), { captions: null })).toEqual({
      selected: [],
      deleted: [],
      failed: [],
      more: true,
    });
  });
});
