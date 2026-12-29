import { ERASE_ACCOUNT } from '@heisreal/database';
import { unlistedLogFields } from '@heisreal/logging';
import { type SecretAccessor, SecretsService } from '@heisreal/secrets';
import {
  agreeAll,
  createPeople,
  grantImage,
  grantUpload,
  outcome,
  rows,
  run,
  submit,
  TestDatabase,
  trustSubmitters,
  edit,
  step,
} from '@heisreal/database/integration-testing';
import {
  StringRecordId,
  type Surreal,
  type SurrealTransaction,
} from 'surrealdb';
import { createHash } from 'node:crypto';
import { CHORES } from '../src/app/chores';
import type { ClerkUsers } from '../src/app/clerk';
import { pendingDeletionsTask } from '../src/app/erasure';
import { expiredRequestKeysTask } from '../src/app/request-keys';
import { oldSenderIpsTask } from '../src/app/sender-ips';
import type { ImageZone } from '../src/app/images';
import { startHousekeeping } from '../src/app/start';
import type { LibraryVideo, StreamLibrary } from '../src/app/stream';
import { runTasks, type TaskContext } from '../src/app/tasks';

/**
 * The nightly housekeeping Job against a real SurrealDB, signed in as service:housekeeping, with
 * a stand-in for Bunny's library. What matters is what it deletes: drafts untouched for 6 months
 * and story videos nothing refers to, and never anything else.
 */

/** Bunny's library, in memory: the list and the deletes. */
class FakeLibrary implements StreamLibrary {
  deleted: string[] = [];
  /** The videos Bunny can't delete now. */
  failing = new Set<string>();
  constructor(public videos: LibraryVideo[]) {}
  async list() {
    return { videos: [...this.videos], complete: true };
  }
  async delete(guid: string) {
    if (this.failing.has(guid)) throw new Error('Bunny answered 503');
    this.deleted.push(guid);
    this.videos = this.videos.filter((v) => v.guid !== guid);
  }
}

/** The images zone, in memory: the story folders and pictures it was asked to delete. */
class FakeZone implements ImageZone {
  deleted: string[] = [];
  files: string[] = [];
  async deleteFolder(folder: string) {
    this.deleted.push(folder);
  }
  async deleteFile(path: string) {
    this.files.push(path);
  }
}

const NOW = new Date();
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3600_000);
let n = 0;
const guid = () => `0f0e0d0c-0b0a-4908-8706-${String(++n).padStart(12, '0')}`;
/** A story id as RequestUpload titles a video (a ULID). */
const storyTitle = () => `01J${String(n).padStart(23, '0')}`;
const story = (
  g: string,
  created: Date | null,
  extra: Partial<LibraryVideo> = {},
): LibraryVideo => ({
  guid: g,
  title: storyTitle(),
  created,
  collectionId: null,
  ...extra,
});

/** As a system user may (the schema lets only those set it): when the story was last touched. */
const touch = (
  migrator: Surreal,
  id: string,
  daysAgo: number,
  fields: Record<string, unknown> = {},
) =>
  run(
    migrator,
    `UPDATE type::record('story', $id) MERGE object::extend($fields, {
       updatedAt: time::now() - type::duration($ago) })`,
    { id, fields, ago: `${daysAgo}d` },
  );
const createDraft = (
  person: Surreal,
  id: string,
  format: 'written' | 'video',
) =>
  run(
    person,
    `CREATE type::record('story', $id) CONTENT {
       themeRefs: [theme:common], submitter: $auth, slug: $id, title: 'Story ' + $id,
       body: $body, primaryFormat: $format }`,
    {
      id,
      format,
      body:
        format === 'written'
          ? `Text of ${id}. ${'Filler words. '.repeat(20)}`
          : undefined,
    },
  );

describe('housekeeping: abandoned drafts and orphaned videos', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  let library: FakeLibrary;
  const V = {} as Record<string, string>;
  const logs: Record<string, unknown>[] = [];
  const OLD_PICTURE = `stories/old_written_draft/${'c'.repeat(32)}.webp`;
  const YOUNG_PICTURE = `stories/young_draft/${'d'.repeat(32)}.webp`;
  const queued = () =>
    rows(migrator, `SELECT kind, ref FROM pendingDeletion ORDER BY ref`);

  const exists = async (id: string) =>
    (await rows(migrator, `SELECT id FROM type::record('story', $id)`, { id }))
      .length === 1;
  const touched = (
    id: string,
    daysAgo: number,
    fields: Record<string, unknown> = {},
  ) => touch(migrator, id, daysAgo, fields);
  /** The story's video: a file row made long ago, which the story points at. */
  const media = (id: string, v: string) =>
    run(
      migrator,
      `CREATE type::record('storyFile', $v) CONTENT {
         story: type::record('story', $id), person: (SELECT VALUE submitter FROM ONLY type::record('story', $id)),
         format: 'video', contentType: 'video/mp4', sizeBytes: 1, storyVersion: 1,
         at: time::now() - 200d };
       UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $v);`,
      { id, v },
    );
  /** The newest log line of each chore named, in that order. */
  const last = (...tasks: string[]) =>
    tasks.map((task) => [...logs].reverse().find((l) => l['task'] === task));
  const draft = createDraft;
  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      CHORES,
      {
        db: housekeeping,
        stream: library,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    const apiUser = await t.service('api_user');
    await createPeople(t, { ann: 'user_ann', bob: 'user_bob' });
    await trustSubmitters(t, 'ann', 'bob');
    const ann = await t.person('user_ann');
    const bob = await t.person('user_bob');
    await agreeAll(ann);
    await agreeAll(bob);

    for (const k of [
      'expired',
      'youngRef',
      'pendingRef',
      'orphanOld',
      'orphanNew',
    ])
      V[k] = guid();
    // Drafts: two abandoned (200 and 190 days), and one touched 184 days ago: inside the forms'
    // 6 months, counted as 186 days.
    await draft(ann, 'old_video_draft', 'video');
    await media('old_video_draft', V.expired);
    await touched('old_video_draft', 200);
    await draft(ann, 'old_written_draft', 'written');
    expect(
      await grantImage(apiUser, {
        story: 'old_written_draft',
        person: 'ann',
        version: 1,
        path: OLD_PICTURE,
      }),
    ).not.toHaveProperty('error');
    await touched('old_written_draft', 190);
    await draft(ann, 'young_draft', 'video');
    expect(
      await grantImage(apiUser, {
        story: 'young_draft',
        person: 'ann',
        version: 1,
        path: YOUNG_PICTURE,
      }),
    ).not.toHaveProperty('error');
    await media('young_draft', V.youngRef);
    await touched('young_draft', 184);
    // Never a draft: sent 200 days ago, and sent then taken down to edit 180 days ago (only a
    // story never sent expires as a draft, Story states 2026-11-11; a story being edited after it
    // was sent has its own 186 days: the suite below).
    await draft(bob, 'old_pending', 'video');
    await media('old_pending', V.pendingRef);
    await submit(bob, 'old_pending');
    await touched('old_pending', 200);
    await draft(bob, 'old_editing', 'written');
    await submit(bob, 'old_editing');
    await edit(bob, 'old_editing');
    await touched('old_editing', 180);
    // RequestUpload twice on Bob's video draft: the first video is replaced, its row recent.
    await draft(bob, 'bob_video', 'video');
    for (const k of ['replaced', 'current']) {
      V[k] = guid();
      const [{ version }] = await rows<{ version: number }>(
        migrator,
        `SELECT version FROM story:bob_video`,
      );
      await run(
        apiUser,
        `CREATE type::record('storyFile', $video) CONTENT {
           story: story:bob_video, person: user:bob, format: 'video', contentType: 'video/mp4',
           sizeBytes: 1000000, durationSeconds: 60, storyVersion: $version }`,
        { video: V[k], version },
      );
    }
    for (const k of ['young', 'site', 'devSeed', 'undated', 'rendering'])
      V[k] = guid();
    // An audio story's picture video, made at Bunny for an open render job's earlier try: no row
    // names it yet, and the job's next try reuses it.
    await run(
      migrator,
      `CREATE mediaJob CONTENT { file: type::record('storyFile', $source), kind: 'render',
         reasons: ['bunny_finished'], madeFile: type::record('storyFile', $made) }`,
      { source: V.pendingRef, made: V.rendering },
    );

    library = new FakeLibrary([
      story(V.expired, ago(240)),
      story(V.youngRef, ago(240)),
      story(V.pendingRef, ago(240)),
      story(V.replaced, ago(240)), // older than its row: Bunny's clock isn't ours
      story(V.current, ago(240)),
      story(V.orphanOld, ago(480)),
      story(V.orphanNew, ago(120)),
      story(V.young, ago(1)), // an upload in progress
      story(V.site, ago(2000), { collectionId: 'site-assets-collection' }),
      story(V.devSeed, ago(2000), { title: 'dev-seed/clip-01' }),
      story(V.undated, null),
      story(V.rendering, ago(480)),
    ]);
  });
  afterAll(() => t?.close());

  it('lets housekeeping read ids, status, dates and media, never what a person wrote (REQ-ACS-002)', async () => {
    const [s] = await rows(
      housekeeping,
      `SELECT currentStatus, updatedAt, record::id(mediaFile) AS video, title, body,
         bylineName, slug
       FROM story:young_draft`,
    );
    expect(s).toMatchObject({ video: V.youngRef });
    for (const field of ['title', 'body', 'bylineName', 'slug']) {
      expect(s[field]).toBeUndefined();
    }
  });

  it('refuses its delete of a draft touched in the last 6 months, or of any non-draft, and any other write (REQ-DAT-001)', async () => {
    await run(
      housekeeping,
      `DELETE story:young_draft; DELETE story:old_pending; DELETE story:old_editing`,
    );
    await run(
      housekeeping,
      `UPDATE story:young_draft SET updatedAt = time::now() - 400d`,
    );
    await run(housekeeping, `DELETE storyFile`);
    // Nor may it queue a live story's picture, or anything but a picture, for deletion.
    await run(
      housekeeping,
      `CREATE pendingDeletion CONTENT { kind: 'image', ref: $young };
       CREATE pendingDeletion CONTENT { kind: 'image', ref: 'stories/none/x.webp' }`,
      { young: YOUNG_PICTURE },
    );
    expect(await queued()).toEqual([]);
    expect(await exists('young_draft')).toBe(true);
    expect(await exists('old_pending')).toBe(true);
    expect(await exists('old_editing')).toBe(true);
    expect(await rows(migrator, `SELECT id FROM storyFile`)).toHaveLength(7);
    const [young] = await rows<{ days: number }>(
      migrator,
      `SELECT VALUE duration::days(time::now() - updatedAt) FROM story:young_draft`,
    );
    expect(young).toBe(184);
  });

  it('in a dry run, only reports the drafts and videos it would delete', async () => {
    expect(await sweep({ dryRun: true })).toBe(0);
    expect(last('expired-drafts', 'orphan-videos')).toEqual([
      expect.objectContaining({
        task: 'expired-drafts',
        dryRun: true,
        selected: 2,
        deleted: 0,
        ids: ['old_video_draft', 'old_written_draft'],
      }),
      // The abandoned draft still shows its video, so it isn't an orphan yet.
      expect.objectContaining({
        task: 'orphan-videos',
        dryRun: true,
        selected: 2,
        deleted: 0,
        ids: [V.orphanOld, V.orphanNew],
      }),
    ]);
    expect(await exists('old_video_draft')).toBe(true);
    expect(library.deleted).toEqual([]);
  });

  it('deletes at most maxDeletions per chore, oldest first', async () => {
    expect(await sweep({ maxDeletions: 1 })).toBe(0);
    expect(last('expired-drafts', 'orphan-videos')).toEqual([
      expect.objectContaining({
        task: 'expired-drafts',
        deleted: 1,
        more: true,
        ids: ['old_video_draft'],
      }),
      expect.objectContaining({
        task: 'orphan-videos',
        deleted: 1,
        more: true,
        ids: [V.orphanOld],
      }),
    ]);
    expect(await exists('old_video_draft')).toBe(false);
    expect(await exists('old_written_draft')).toBe(true);
  });

  it('then deletes the rest, the deleted draft’s video included, and nothing it must keep (REQ-DAT-001, REQ-DAT-011)', async () => {
    expect(await sweep()).toBe(0);
    expect(await exists('old_written_draft')).toBe(false);
    expect(library.deleted.sort()).toEqual(
      [V.orphanOld, V.expired, V.orphanNew].sort(),
    );
    for (const id of [
      'young_draft',
      'old_pending',
      'old_editing',
      'bob_video',
    ]) {
      expect(await exists(id)).toBe(true);
    }
    expect(library.videos.map((v) => v.guid).sort()).toEqual(
      [
        V.youngRef,
        V.pendingRef,
        V.replaced,
        V.current,
        V.young,
        V.site,
        V.devSeed,
        V.undated,
        V.rendering,
      ].sort(),
    );
  });

  it('queues the deleted drafts’ picture folders, and deletes them once the images zone can be used, the last time after the slowest upload a PUT link allows (REQ-DAT-001)', async () => {
    const folders = ['stories/old_video_draft/', 'stories/old_written_draft/'];
    expect(await queued()).toEqual(
      folders.map((ref) => ({ kind: 'image', ref })),
    );
    const zone = new FakeZone();
    expect(await sweep({ images: zone, dryRun: true })).toBe(0);
    expect(zone.deleted).toEqual([]);
    // Straight away: deleted, but a PUT link signed before the draft went may still be used, so
    // the rows wait for their final pass (fn::erasure::final_pass_after), tries unchanged.
    expect(await sweep({ images: zone })).toBe(0);
    expect(zone.deleted.sort()).toEqual(folders);
    expect(
      await rows(
        migrator,
        `SELECT VALUE [attempts, nextAttemptAt = finalPassAt, finalPassAt > time::now() + 10h4m]
         FROM pendingDeletion`,
      ),
    ).toEqual([
      [0, true, true],
      [0, true, true],
    ]);
    expect(await sweep({ images: zone })).toBe(0);
    expect(zone.deleted).toHaveLength(2);
    // Once the final pass is due (10 hours 5 minutes on), it deletes them again, and they’re done.
    await run(
      migrator,
      `UPDATE pendingDeletion SET finalPassAt = time::now() - 1s, nextAttemptAt = time::now() - 1s`,
    );
    expect(await sweep({ images: zone })).toBe(0);
    expect(zone.deleted.slice(2).sort()).toEqual(folders);
    expect(await queued()).toEqual([]);
  });

  it('is safe to run again: nothing left to do', async () => {
    const before = library.deleted.length;
    expect(await sweep()).toBe(0);
    expect(last('expired-drafts', 'orphan-videos')).toEqual([
      expect.objectContaining({
        task: 'expired-drafts',
        selected: 0,
        deleted: 0,
      }),
      expect.objectContaining({
        task: 'orphan-videos',
        selected: 0,
        deleted: 0,
      }),
    ]);
    expect(library.deleted).toHaveLength(before);
  });
});

/**
 * Joel, 2026-11-11, "More M3 answers": a rejected story is deleted the settings' days (90)
 * after its rejection, and a story left in editing after it was sent the settings' days (186)
 * after it was last touched. Admins change both on the Limits page. Never a pending, approved or
 * hidden story (never one the site took off itself, however long ago).
 */
describe('housekeeping: old rejected and abandoned stories', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  let library: FakeLibrary;
  const V = {} as Record<string, string>;
  const logs: Record<string, unknown>[] = [];
  const exists = async (id: string) =>
    (await rows(migrator, `SELECT id FROM type::record('story', $id)`, { id }))
      .length === 1;
  const last = (...tasks: string[]) =>
    tasks.map((task) => [...logs].reverse().find((l) => l['task'] === task));
  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      CHORES,
      {
        db: housekeeping,
        stream: library,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  /** A moderator's decision, as a system user may write it: with its time `daysAgo`. */
  const decided = (id: string, action: string, daysAgo: number) =>
    step(migrator, id, action, {
      actor: 'moderator',
      by: new StringRecordId('user:moderator'),
      at: new Date(Date.now() - daysAgo * 86_400_000),
    });
  const deletesAt = async (id: string) => {
    const [at] = await rows<string | null>(
      migrator,
      `SELECT VALUE fn::story::deletes_at(id) FROM type::record('story', $id)`,
      { id },
    );
    return at;
  };

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    await createPeople(t, { cat: 'user_cat' });
    await trustSubmitters(t, 'cat');
    const cat = await t.person('user_cat');
    await agreeAll(cat);
    const video = (id: string, v: string) =>
      run(
        migrator,
        `CREATE type::record('storyFile', $v) CONTENT {
           story: type::record('story', $id), person: user:cat, format: 'video',
           contentType: 'video/mp4', sizeBytes: 1, storyVersion: 1, at: time::now() - 200d };
         UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $v);`,
        { id, v },
      );
    V.rejected = guid();

    // Rejected 91 and 85 days ago (one with its video at Bunny).
    await createDraft(cat, 'old_rejected', 'video');
    await video('old_rejected', V.rejected);
    await submit(cat, 'old_rejected');
    await decided('old_rejected', 'rejected', 91);
    await createDraft(cat, 'young_rejected', 'written');
    await submit(cat, 'young_rejected');
    await decided('young_rejected', 'rejected', 85);
    // Sent back 200 days ago, untouched for 187 days; taken down to edit, untouched for 185.
    await createDraft(cat, 'old_sent_back', 'written');
    await submit(cat, 'old_sent_back');
    await decided('old_sent_back', 'changesRequested', 200);
    await touch(migrator, 'old_sent_back', 187);
    await createDraft(cat, 'young_editing', 'written');
    await submit(cat, 'young_editing');
    await edit(cat, 'young_editing');
    await touch(migrator, 'young_editing', 185);
    // Waiting for review for 400 days: never deleted.
    await createDraft(cat, 'old_pending', 'written');
    await submit(cat, 'old_pending');
    await touch(migrator, 'old_pending', 400);
    // Joel, 2026-11-14: published, then taken off the site by the site itself 400 days
    // ago (its media failed) and untouched since: never deleted automatically.
    await createDraft(cat, 'site_hidden', 'written');
    await submit(cat, 'site_hidden');
    await decided('site_hidden', 'approved', 401);
    await step(migrator, 'site_hidden', 'hiddenBySystem', {
      actor: 'system',
      hiddenReason: 'media_unavailable',
      at: new Date(Date.now() - 400 * 86_400_000),
    });
    await touch(migrator, 'site_hidden', 400);
    // Approved, then taken down to edit: its approval is history, with a publishedAt.
    await createDraft(cat, 'approved_then_edited', 'written');
    await submit(cat, 'approved_then_edited');
    await decided('approved_then_edited', 'approved', 10);
    await edit(cat, 'approved_then_edited');

    // Joel, 2026-11-20: rejected 120 days ago, then overturned 100 days ago: put back in
    // the waiting list, or approved. Neither is rejected any more, so neither is due.
    for (const [id, action] of [
      ['requeued_rejected', 'returnedToQueue'],
      ['approved_rejected', 'approved'],
    ]) {
      await createDraft(cat, id, 'written');
      await submit(cat, id);
      await decided(id, 'rejected', 120);
      await decided(id, action, 100);
      await touch(migrator, id, 100);
    }

    library = new FakeLibrary([story(V.rejected, ago(240))]);
  });
  afterAll(() => t?.close());

  it('lets housekeeping read a status entry’s state and time, never who wrote it, what it said or what happened (REQ-ACS-002)', async () => {
    const [entry] = await rows(
      housekeeping,
      `SELECT status, at, comment, by, actor, action, storyVersion
       FROM ONLY (SELECT VALUE currentStatus FROM ONLY story:old_rejected)`,
    );
    expect(entry).toMatchObject({ status: 'rejected' });
    expect(entry['at']).toBeDefined();
    for (const field of ['comment', 'by', 'actor', 'action', 'storyVersion']) {
      expect(entry[field]).toBeUndefined();
    }
  });

  it('lets housekeeping read only the story, state and time of every status entry that isn’t pending, an old approval’s publishedAt never', async () => {
    // The approval really carries a publishedAt (as the migrator sees it).
    const [approval] = await rows(
      migrator,
      `SELECT publishedAt FROM storyStatusLog
       WHERE story = story:approved_then_edited AND action = 'approved'`,
    );
    expect(approval['publishedAt']).toBeDefined();
    const entries = await rows(
      housekeeping,
      `SELECT * FROM storyStatusLog WHERE story = story:approved_then_edited`,
    );
    // The pending ("sent") entry holds no address 30 days old, so it isn't housekeeping's to see
    // (block list: only such entries are, so the chore can pick them without reading the address).
    expect(entries.map((e) => e['status']).sort()).toEqual([
      'approved',
      'editing',
    ]);
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'at',
        'id',
        'status',
        'story',
      ]);
    }
  });

  it('dates each deletion by the one rule: 90 days after a rejection, 186 after the last touch while editing, never while pending (REQ-DAT-004, REQ-DAT-005, REQ-DAT-008, REQ-DAT-029)', async () => {
    const days = async (id: string) => {
      const at = await deletesAt(id);
      return at === null || at === undefined
        ? null
        : Math.round((Date.parse(String(at)) - Date.now()) / 86_400_000);
    };
    expect(await days('old_rejected')).toBe(-1);
    expect(await days('young_rejected')).toBe(5);
    expect(await days('old_sent_back')).toBe(-1);
    expect(await days('young_editing')).toBe(1);
    expect(await days('old_pending')).toBeNull();
    expect(await days('site_hidden')).toBeNull();
    // The 90 days stop once a story leaves Rejected.
    expect(await days('requeued_rejected')).toBeNull();
    expect(await days('approved_rejected')).toBeNull();
  });

  it('refuses its delete of a story not yet due, or of any pending story (REQ-DAT-008)', async () => {
    await run(
      housekeeping,
      `DELETE story:young_rejected; DELETE story:young_editing; DELETE story:old_pending;
       DELETE story:site_hidden; DELETE story:requeued_rejected; DELETE story:approved_rejected`,
    );
    for (const id of [
      'young_rejected',
      'young_editing',
      'old_pending',
      'site_hidden',
      'approved_then_edited',
      'requeued_rejected',
      'approved_rejected',
    ]) {
      expect(await exists(id)).toBe(true);
    }
  });

  it('in a dry run, only reports the stories it would delete', async () => {
    expect(await sweep({ dryRun: true })).toBe(0);
    expect(last('rejected-stories', 'abandoned-stories')).toEqual([
      expect.objectContaining({
        task: 'rejected-stories',
        dryRun: true,
        selected: 1,
        deleted: 0,
        ids: ['old_rejected'],
      }),
      expect.objectContaining({
        task: 'abandoned-stories',
        dryRun: true,
        selected: 1,
        deleted: 0,
        ids: ['old_sent_back'],
      }),
    ]);
    expect(await exists('old_rejected')).toBe(true);
    expect(await exists('old_sent_back')).toBe(true);
  });

  it('deletes the due stories, the rejected one’s video at Bunny too, and keeps the rest (REQ-DAT-004, REQ-DAT-005, REQ-DAT-008, REQ-DAT-029)', async () => {
    expect(await sweep()).toBe(0);
    expect(last('rejected-stories', 'abandoned-stories')).toEqual([
      expect.objectContaining({ deleted: 1, ids: ['old_rejected'] }),
      expect.objectContaining({ deleted: 1, ids: ['old_sent_back'] }),
    ]);
    expect(await exists('old_rejected')).toBe(false);
    expect(await exists('old_sent_back')).toBe(false);
    expect(library.deleted).toEqual([V.rejected]);
    // Gone with the story, as when its owner deletes it.
    expect(
      await rows(
        migrator,
        `SELECT id FROM storyStatusLog WHERE story IN [story:old_rejected, story:old_sent_back]`,
      ),
    ).toEqual([]);
    for (const id of [
      'young_rejected',
      'young_editing',
      'old_pending',
      'site_hidden',
      'approved_then_edited',
      'requeued_rejected',
      'approved_rejected',
    ]) {
      expect(await exists(id)).toBe(true);
    }
  });

  it('uses the times an admin saved on the Limits page (REQ-DAT-007)', async () => {
    // Rejected stories kept 80 days, stories being edited 184 days.
    await run(
      migrator,
      `UPDATE submissionSettings:current MERGE { rejectedRetentionDays: 80, editingRetentionDays: 184 }`,
    );
    expect(await sweep()).toBe(0);
    expect(last('rejected-stories', 'abandoned-stories')).toEqual([
      expect.objectContaining({ deleted: 1, ids: ['young_rejected'] }),
      expect.objectContaining({ deleted: 1, ids: ['young_editing'] }),
    ]);
    expect(await exists('old_pending')).toBe(true);
    expect(await exists('site_hidden')).toBe(true);
  });
});

/**
 * Joel, 2026-11-05: the request keys ("already done" notes) are useless after their
 * 24 hours, so the nightly run deletes those, whoever they belong to, and nothing else.
 */
describe('housekeeping: expired request keys', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  const logs: Record<string, unknown>[] = [];
  const KEYS = {
    annOld: `idempotencyKey:['api-user', user:ann, 'ann-secret-key-old']`,
    annNew: `idempotencyKey:['api-user', user:ann, 'ann-secret-key-new']`,
    svixOld: `idempotencyKey:['api-user', 'svix', 'msg_old']`,
    adminOld: `idempotencyKey:['api-admin', user:admin, 'admin-old']`,
    adminNew: `idempotencyKey:['api-admin', user:admin, 'admin-new']`,
  };
  /** Hours until each key expires; a negative number has already passed. */
  const HOURS_LEFT: Record<string, number> = {
    [KEYS.annOld]: -1,
    [KEYS.annNew]: 23,
    [KEYS.svixOld]: -1,
    [KEYS.adminOld]: -30,
    [KEYS.adminNew]: 1,
  };
  const LIVE = [KEYS.annNew, KEYS.adminNew];
  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      [expiredRequestKeysTask],
      {
        db: housekeeping,
        stream: null,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  const left = async () =>
    (
      await rows<string>(
        migrator,
        `SELECT VALUE record::id(id)[2] FROM idempotencyKey`,
      )
    ).sort();

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    await createPeople(t, { ann: 'user_ann', admin: 'user_admin' });
    // Nobody may choose a key's expiry (the database sets it to 24 hours after the write). To
    // write keys that have already expired, the migrator lifts that rule in this file's own
    // database for these writes only, then puts back the shipped definition unchanged. The
    // permissions under test are the table's, which stay as shipped throughout.
    const field = async () =>
      (
        await rows<{ fields: Record<string, string> }>(
          migrator,
          `INFO FOR TABLE idempotencyKey`,
        )
      )[0].fields.expiresAt;
    const shipped = await field();
    expect(shipped).toMatch(/ VALUE \$before OR time::now\(\) \+ 1d /);
    expect(
      await outcome(
        migrator,
        [
          'BEGIN',
          'DEFINE FIELD OVERWRITE expiresAt ON idempotencyKey TYPE datetime',
          ...Object.keys(HOURS_LEFT).map(
            (key, i) =>
              `CREATE ${key} SET requestHash = 'h', status = 201,
               expiresAt = <datetime> $at[${i}]`,
          ),
          shipped.replace(/^DEFINE FIELD /, 'DEFINE FIELD OVERWRITE '),
          'COMMIT',
        ].join(';\n'),
        {
          at: Object.values(HOURS_LEFT).map((h) =>
            new Date(Date.now() + h * 3_600_000).toISOString(),
          ),
        },
      ),
    ).not.toHaveProperty('error');
    expect(await field()).toBe(shipped);
  });
  afterAll(() => t?.close());

  it('can read only expired keys, and can change or delete no key still valid', async () => {
    expect(
      (
        await rows<string>(
          housekeeping,
          `SELECT VALUE record::id(id)[2] FROM idempotencyKey`,
        )
      ).sort(),
    ).toEqual(['admin-old', 'ann-secret-key-old', 'msg_old']);
    for (const key of LIVE) {
      expect(await rows(housekeeping, `SELECT * FROM ${key}`)).toEqual([]);
      await run(housekeeping, `UPDATE ${key} SET status = 500`);
      await run(housekeeping, `DELETE ${key}`);
    }
    await run(housekeeping, `UPDATE ${KEYS.annOld} SET status = 500`);
    expect(
      (
        await rows<[string, number]>(
          migrator,
          `SELECT VALUE [record::id(id)[2], status] FROM idempotencyKey`,
        )
      ).sort(),
    ).toEqual([
      ['admin-new', 201],
      ['admin-old', 201],
      ['ann-secret-key-new', 201],
      ['ann-secret-key-old', 201],
      ['msg_old', 201],
    ]);
  });

  it('in a dry run, only reports how many it would delete, never the keys themselves', async () => {
    expect(await sweep({ dryRun: true })).toBe(0);
    expect(logs.at(-1)).toMatchObject({
      task: 'expired-request-keys',
      selected: 3,
      deleted: 0,
    });
    expect(JSON.stringify(logs)).not.toMatch(/secret|msg_old|admin-old|user:/);
    expect(await left()).toHaveLength(5);
  });

  it('deletes every expired key, a person’s, a webhook’s and an admin’s, and keeps the rest (REQ-DAT-015)', async () => {
    expect(await sweep()).toBe(0);
    expect(logs.at(-1)).toMatchObject({
      task: 'expired-request-keys',
      selected: 3,
      deleted: 3,
      failed: 0,
      more: false,
    });
    expect(JSON.stringify(logs)).not.toMatch(/secret|msg_old|admin-old|user:/);
    expect(await left()).toEqual(['admin-new', 'ann-secret-key-new']);
    expect(await sweep()).toBe(0);
    expect(logs.at(-1)).toMatchObject({ selected: 0, deleted: 0 });
  });
});

describe('housekeeping: the IP addresses stories were sent from (block list)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  const logs: Record<string, unknown>[] = [];
  const DAY = 24 * 3_600_000;
  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      [oldSenderIpsTask],
      {
        db: housekeeping,
        stream: null,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  const addresses = async () =>
    (
      await rows<string>(
        migrator,
        `SELECT VALUE senderIp FROM storyStatusLog WHERE senderIp != NONE`,
      )
    ).sort();

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    await createPeople(t, { ann: 'user_ann' });
    await trustSubmitters(t, 'ann');
    const ann = await t.person('user_ann');
    await agreeAll(ann);
    // Stories sent 31 and 29 days ago, as dev-seed's history loads them (a system user may
    // date an entry), and one sent just now in the person's own session.
    for (const [id, days, ip] of [
      ['ip_old', 31, '203.0.113.1'],
      ['ip_recent', 29, '203.0.113.2'],
      ['ip_now', 0, '2001:db8::7'],
    ] as const) {
      await run(
        ann,
        `CREATE type::record('story', $id) SET submitter = $auth, slug = $id, title = 'Story',
           body = $body, primaryFormat = 'written', themeRefs = [theme:common]`,
        { id, body: 'x'.repeat(250) },
      );
      await run(
        days ? migrator : ann,
        `CREATE storyStatusLog CONTENT object::extend({ story: type::record('story', $id),
           action: 'sent', senderIp: $ip }, $old)`,
        {
          id,
          ip,
          old: days
            ? { actor: 'person', at: new Date(Date.now() - days * DAY) }
            : {},
        },
      );
    }
  });
  afterAll(() => t?.close());

  it('in a dry run, only reports the entries it would clear, never an address', async () => {
    expect(await sweep({ dryRun: true })).toBe(0);
    expect(logs.at(-1)).toMatchObject({
      task: 'old-sender-ips',
      selected: 1,
      deleted: 0,
    });
    expect(JSON.stringify(logs)).not.toMatch(/203\.0\.113|2001:db8/);
    expect(await addresses()).toHaveLength(3);
  });

  it('clears the address 30 days after a story was sent, keeps the newer ones, and is safe to run again (REQ-DAT-016)', async () => {
    expect(await sweep()).toBe(0);
    expect(logs.at(-1)).toMatchObject({
      task: 'old-sender-ips',
      selected: 1,
      deleted: 1,
      failed: 0,
      more: false,
    });
    expect(JSON.stringify(logs)).not.toMatch(/203\.0\.113|2001:db8/);
    expect(await addresses()).toEqual(['2001:db8::7', '203.0.113.2']);
    // The entry stays: the status log is append-only.
    expect(
      await rows(
        migrator,
        `SELECT VALUE status FROM storyStatusLog WHERE story = story:ip_old`,
      ),
    ).toEqual(['pending']);
    expect(await sweep()).toBe(0);
    expect(logs.at(-1)).toMatchObject({ selected: 0, deleted: 0 });
  });
});

/**
 * The deletions racing what can make a draft no longer expired (Codex review, round 1). Each test
 * interleaves two sessions deterministically, as libs/database's concurrency suite does: A begins
 * and writes (uncommitted), B runs and commits, then A commits and fails with a retryable
 * conflict. Exactly one of them wins, and the loser's retry sees the winner's write.
 */
describe('housekeeping racing a resumed upload', () => {
  const CONFLICT = /Transaction conflict.*can be retried/s;
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  let apiUser: Surreal;
  let cat: Surreal;
  const commit = async (tx: SurrealTransaction) => {
    try {
      await tx.commit();
      return 'committed';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };
  const exists = async (id: string) =>
    (await rows(migrator, `SELECT id FROM type::record('story', $id)`, { id }))
      .length === 1;
  /** As the expired-drafts chore deletes one. */
  const DELETE = `DELETE type::record('story', $id) WHERE fn::story::draft_expired(id) RETURN BEFORE`;
  /** As api-user renews a file row before signing its link again (Uploads.request, resume). */
  const RENEW = `RETURN fn::upload::renew(type::record('story', $id), user:cat, $video)`;
  /** Cat's video draft with its upload's row, then left for 200 days: expired. */
  async function abandonedVideoDraft(id: string): Promise<string> {
    const video = guid();
    await createDraft(cat, id, 'video');
    const [{ version }] = await rows<{ version: number }>(
      migrator,
      `SELECT version FROM type::record('story', $id)`,
      { id },
    );
    await run(
      apiUser,
      `CREATE type::record('storyFile', $video) CONTENT {
         story: type::record('story', $id), person: user:cat, format: 'video',
         contentType: 'video/mp4', sizeBytes: 1000000, durationSeconds: 60,
         storyVersion: $version }`,
      { video, id, version },
    );
    await touch(migrator, id, 200);
    return video;
  }
  const sweep = (library: StreamLibrary) =>
    runTasks(
      CHORES,
      {
        db: housekeeping,
        stream: library,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
      },
      () => undefined,
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    apiUser = await t.service('api_user');
    await createPeople(t, { cat: 'user_cat' });
    await trustSubmitters(t, 'cat');
    cat = await t.person('user_cat');
    await agreeAll(cat);
  });
  afterAll(() => t?.close());

  it('a resume that commits first keeps the draft and its video: the deletion conflicts, and its retry finds the draft touched (REQ-DAT-001)', async () => {
    const video = await abandonedVideoDraft('resumed_first');
    const deleting = await housekeeping.beginTransaction();
    expect(
      await rows(deleting as unknown as Surreal, DELETE, {
        id: 'resumed_first',
      }),
    ).toHaveLength(1); // uncommitted
    const [renewed] = await run(apiUser, RENEW, { id: 'resumed_first', video });
    expect(renewed).toBeTruthy(); // committed: api-user may sign the link
    expect(await commit(deleting)).toMatch(CONFLICT);

    // The next run (or the chore's own retry) leaves the draft, and so its video.
    const library = new FakeLibrary([story(video, ago(240))]);
    expect(await sweep(library)).toBe(0);
    expect(await exists('resumed_first')).toBe(true);
    expect(library.deleted).toEqual([]);
  });

  it('a deletion that commits first refuses the resume: its retry finds no draft, so no link is signed', async () => {
    const video = await abandonedVideoDraft('deleted_first');
    const renewing = await apiUser.beginTransaction();
    const [renewed] = await run(renewing as unknown as Surreal, RENEW, {
      id: 'deleted_first',
      video,
    });
    expect(renewed).toBeTruthy(); // uncommitted
    expect(
      await rows(housekeeping, DELETE, { id: 'deleted_first' }),
    ).toHaveLength(1);
    expect(await commit(renewing)).toMatch(CONFLICT);

    // The file's row went with the draft, so the retry renews nothing (api-user then answers
    // that there is nothing to resume).
    const [again] = await run(apiUser, RENEW, { id: 'deleted_first', video });
    expect(again ?? null).toBeNull();
    expect(await exists('deleted_first')).toBe(false);
    expect(
      await rows(migrator, `SELECT id FROM type::record('storyFile', $video)`, {
        video,
      }),
    ).toEqual([]);
  });
});

/**
 * Joel, 2026-11-05 and 2026-12-16 (TC19); db review 2, section 6 item 7: a file a story stopped
 * pointing at is deleted once no upload link for it can still be used, then its row, whole. A file
 * that couldn't be deleted keeps its row for the next night.
 */
describe('housekeeping: files stories stopped showing', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  let library: FakeLibrary;
  const logs: Record<string, unknown>[] = [];
  const OLD_VIDEO = guid();
  const NEW_VIDEO = guid();
  // A dev-seed placeholder's made-up id (nothing at Bunny: its delete answers 404).
  const PLACEHOLDER = '00000000-0000-0000-0000-00000000a0ff';
  const OLD_PICTURE = `stories/dot_video/${'e'.repeat(32)}.webp`;
  const NEW_PICTURE = `stories/dot_video/${'f'.repeat(32)}.webp`;
  const SEED_PICTURE = 'dev-seed/hills.webp';
  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      CHORES,
      {
        db: housekeeping,
        stream: library,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  const last = (task: string) =>
    [...logs].reverse().find((l) => l['task'] === task);
  /** Which of these files still have a row. */
  const withRow = async (...keys: string[]) => {
    const left = await rows<string>(
      migrator,
      `SELECT VALUE record::id(id) FROM storyFile`,
    );
    return keys.filter((key) => left.includes(key));
  };
  /** Housekeeping's own delete of a row, outside its chore. */
  const deleteRow = (key: string) =>
    run(housekeeping, `DELETE type::record('storyFile', $key)`, { key });
  /**
   * As if the story stopped pointing at them `ago` ago (a SurrealQL duration): by default past
   * the longest upload link (10 hours) and its hour's room.
   */
  const detachedLongAgo = (ago = '11h1m') =>
    run(
      migrator,
      `UPDATE storyFile SET detachedAt = time::now() - <duration> $ago WHERE detachedAt != NONE`,
      { ago },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    const apiUser = await t.service('api_user');
    await createPeople(t, { dot: 'user_dot' });
    await trustSubmitters(t, 'dot');
    const dot = await t.person('user_dot');
    await agreeAll(dot);
    await createDraft(dot, 'dot_video', 'video');
    // Dot uploads a video and a picture, then replaces each: the first ones are detached.
    let version = 1;
    for (const video of [OLD_VIDEO, NEW_VIDEO]) {
      expect(
        await grantUpload(apiUser, {
          video,
          story: 'dot_video',
          person: 'dot',
          version: version++,
        }),
      ).not.toHaveProperty('error');
    }
    expect(
      await grantImage(apiUser, {
        story: 'dot_video',
        person: 'dot',
        version: version++,
        path: OLD_PICTURE,
      }),
    ).not.toHaveProperty('error');
    expect(
      await grantImage(apiUser, {
        story: 'dot_video',
        person: 'dot',
        version: version++,
        path: NEW_PICTURE,
        expectedImage: OLD_PICTURE,
      }),
    ).not.toHaveProperty('error');
    // Dev-seed's way (a system user): its story's own rows, a placeholder clip and a picture
    // outside the stories' folders; the story then points at another file of its own, which
    // detaches them.
    await createDraft(dot, 'seed_a', 'video');
    await createDraft(dot, 'seed_b', 'video');
    await run(
      migrator,
      `CREATE type::record('storyFile', $placeholder) CONTENT { story: story:seed_a,
         person: user:dot, format: 'video', contentType: 'video/mp4', sizeBytes: 1,
         storyVersion: 1 };
       CREATE type::record('storyFile', $seed) CONTENT { story: story:seed_a, person: user:dot,
         format: 'image', contentType: 'image/webp', sizeBytes: 1, storyVersion: 1 };
       CREATE type::record('storyFile', $other) CONTENT { story: story:seed_a, person: user:dot,
         format: 'video', contentType: 'video/mp4', sizeBytes: 1, storyVersion: 1 };
       UPDATE story:seed_a SET mediaFile = type::record('storyFile', $placeholder),
         image = { file: type::record('storyFile', $seed) };
       UPDATE story:seed_a SET mediaFile = type::record('storyFile', $other), image = NONE;`,
      {
        placeholder: PLACEHOLDER,
        seed: SEED_PICTURE,
        other: guid(),
      },
    );
    library = new FakeLibrary([]);
  });
  afterAll(() => t?.close());

  it('marks a replaced file detached, and leaves it while an upload link for it may still be used', async () => {
    expect(
      (
        await rows<string>(
          migrator,
          `SELECT VALUE record::id(id) FROM storyFile WHERE detachedAt != NONE`,
        )
      ).sort(),
    ).toEqual([PLACEHOLDER, OLD_VIDEO, SEED_PICTURE, OLD_PICTURE].sort());
    const zone = new FakeZone();
    expect(await sweep({ images: zone })).toBe(0);
    expect(last('detached-files')).toMatchObject({ selected: 0, deleted: 0 });
    expect(library.deleted).toEqual([]);
    expect(zone.files).toEqual([]);
    // Nor may housekeeping delete its row yet.
    await deleteRow(OLD_VIDEO);
    expect(await withRow(OLD_VIDEO)).toEqual([OLD_VIDEO]);
  });

  it('still leaves them 10 hours on: a link given out just before could still be in use (REQ-DAT-046)', async () => {
    await detachedLongAgo('10h59m');
    const zone = new FakeZone();
    expect(await sweep({ images: zone })).toBe(0);
    expect(last('detached-files')).toMatchObject({ selected: 0, deleted: 0 });
    expect(library.deleted).toEqual([]);
    await deleteRow(OLD_VIDEO);
    expect(await withRow(OLD_VIDEO)).toEqual([OLD_VIDEO]);
  });

  it('keeps the row of a file Bunny couldn’t delete, for the next night (REQ-DAT-046)', async () => {
    await detachedLongAgo();
    library.failing.add(OLD_VIDEO);
    try {
      expect(await sweep()).toBe(1);
    } finally {
      library.failing.delete(OLD_VIDEO);
    }
    expect(last('detached-files')).toMatchObject({ failed: 1 });
    expect(library.deleted).not.toContain(OLD_VIDEO);
    // The placeholder's made-up id is deleted like any video (at Bunny it answers 404: done).
    expect(library.deleted).toContain(PLACEHOLDER);
    // Without the images zone, a picture waits too.
    expect(await withRow(OLD_VIDEO, OLD_PICTURE, PLACEHOLDER)).toEqual([
      OLD_VIDEO,
      OLD_PICTURE,
    ]);
  });

  it('then deletes the files and their whole rows, but never dev-seed’s fixed pictures themselves, nor the row of a file a story shows (REQ-DAT-046)', async () => {
    const zone = new FakeZone();
    expect(await sweep({ images: zone, dryRun: true })).toBe(0);
    expect(await withRow(OLD_VIDEO, OLD_PICTURE)).toHaveLength(2);
    expect(await sweep({ images: zone })).toBe(0);
    expect(library.deleted).toContain(OLD_VIDEO);
    expect(zone.files).toEqual([OLD_PICTURE]);
    expect(
      await withRow(OLD_VIDEO, OLD_PICTURE, PLACEHOLDER, SEED_PICTURE),
    ).toEqual([]);
    // Once is enough.
    expect(await sweep({ images: zone })).toBe(0);
    expect(last('detached-files')).toMatchObject({ selected: 0 });
    // What the story shows stays, and housekeeping's own delete of it is refused.
    await deleteRow(NEW_VIDEO);
    await sweep({ images: zone });
    expect(await withRow(NEW_VIDEO, NEW_PICTURE)).toEqual([
      NEW_VIDEO,
      NEW_PICTURE,
    ]);
    // The uploads still count towards Dot's limits: two videos and two pictures.
    expect(
      await rows(
        migrator,
        `SELECT VALUE format FROM uploadLog WHERE person = user:dot ORDER BY format`,
      ),
    ).toEqual(['image', 'image', 'video', 'video']);
  });
});

/**
 * The records the limits count from (submissionLog, uploadLog) are kept 7 days for everyone, also
 * for someone who never sends or uploads again.
 */
describe('housekeeping: the records the limits count from', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  const logs: Record<string, unknown>[] = [];
  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      CHORES,
      {
        db: housekeeping,
        stream: new FakeLibrary([]),
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  const last = (task: string) =>
    [...logs].reverse().find((l) => l['task'] === task);
  const left = (table: string) =>
    rows<string>(
      migrator,
      `SELECT VALUE <string> record::id(id) FROM type::table($table) ORDER BY id`,
      { table },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    await createPeople(t, { eli: 'user_eli' });
    // Eli sent a story and uploaded a video 8 days ago, and again 6 days ago, and never came back.
    await run(
      migrator,
      `CREATE submissionLog:old CONTENT { person: user:eli, at: time::now() - 8d };
       CREATE submissionLog:young CONTENT { person: user:eli, at: time::now() - 6d };
       CREATE uploadLog:old CONTENT { person: user:eli, format: 'video', at: time::now() - 8d };
       CREATE uploadLog:young CONTENT { person: user:eli, format: 'video', at: time::now() - 6d };`,
    );
  });
  afterAll(() => t?.close());

  it('reads and deletes only entries over 7 days old, and a dry run deletes none', async () => {
    for (const table of ['submissionLog', 'uploadLog']) {
      expect(
        await rows(
          housekeeping,
          `SELECT VALUE <string> record::id(id) FROM type::table($table)`,
          { table },
        ),
      ).toEqual(['old']);
      await run(housekeeping, `DELETE type::record($table, 'young')`, {
        table,
      });
    }
    expect(await sweep({ dryRun: true })).toBe(0);
    expect(last('old-limit-logs')).toMatchObject({ selected: 2, deleted: 0 });
    expect(await left('submissionLog')).toEqual(['old', 'young']);
    expect(await left('uploadLog')).toEqual(['old', 'young']);
  });

  it('deletes an upload over 7 days old though its person never uploads again, and keeps a younger one (REQ-DAT-051)', async () => {
    expect(await sweep()).toBe(0);
    expect(await left('uploadLog')).toEqual(['young']);
  });

  it('deletes a submission over 7 days old though its person never sends again, and keeps a younger one (REQ-DAT-014)', async () => {
    expect(await sweep()).toBe(0);
    expect(await left('submissionLog')).toEqual(['young']);
  });
});

describe('housekeeping: queued deletions', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  let library: FakeLibrary;
  /** Clerk's users, in memory: the deletes, and which of them fail. */
  class FakeClerk implements ClerkUsers {
    deleted: string[] = [];
    failing = new Set<string>();
    async delete(id: string) {
      if (this.failing.has(id)) throw new Error('Clerk answered 503');
      this.deleted.push(id);
    }
  }
  const clerk = new FakeClerk();
  const logs: Record<string, unknown>[] = [];
  const EVA_VIDEO = guid();
  const FRED_VIDEO = guid();

  const sweep = (over: Partial<TaskContext> = {}) =>
    runTasks(
      [pendingDeletionsTask],
      {
        db: housekeeping,
        stream: library,
        clerk,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  // Their stories' picture folders wait too (no images zone here): the describes either side.
  const queued = () =>
    rows<{ ref: string; attempts: number }>(
      migrator,
      `SELECT ref, attempts FROM pendingDeletion WHERE kind != 'image' ORDER BY ref`,
    );
  const erased = async (who: string) =>
    (
      await rows(
        migrator,
        `SELECT VALUE status = 'deleted' FROM ONLY type::record('user', $who)`,
        { who },
      )
    )[0];

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    const apiUser = await t.service('api_user');
    await createPeople(t, { eva: 'user_eva', fred: 'user_fred' });
    await trustSubmitters(t, 'eva', 'fred');
    for (const [who, video] of [
      ['eva', EVA_VIDEO],
      ['fred', FRED_VIDEO],
    ]) {
      const person = await t.person(`user_${who}`);
      await agreeAll(person);
      await createDraft(person, `${who}_video`, 'video');
      expect(
        await grantUpload(apiUser, {
          video,
          story: `${who}_video`,
          person: who,
          version: 1,
        }),
      ).not.toHaveProperty('error');
    }
    // Eva and Fred deleted their accounts; Bunny and Clerk couldn't be reached, so their
    // deletions wait.
    for (const who of ['eva', 'fred']) {
      await run(apiUser, ERASE_ACCOUNT, {
        clerkUserId: `user_${who}`,
        reason: 'account_deleted',
      });
    }
    library = new FakeLibrary([
      story(EVA_VIDEO, ago(1)),
      story(FRED_VIDEO, ago(1)),
    ]);
  });
  afterAll(() => t?.close());

  it('in a dry run, only reports what it would do', async () => {
    expect(await sweep({ dryRun: true })).toBe(0);
    expect(logs.at(-1)).toEqual(
      expect.objectContaining({
        task: 'pending-deletions',
        selected: 4,
        deleted: 0,
      }),
    );
    expect(await queued()).toHaveLength(4);
  });

  it('without Clerk’s key, leaves Clerk deletions waiting, untried', async () => {
    expect(await sweep({ clerk: null, maxDeletions: 2, dryRun: true })).toBe(0);
    // Only the two videos are due here.
    expect(logs.at(-1)).toMatchObject({
      task: 'pending-deletions',
      selected: 2,
      more: false,
    });
  });

  it('works through the queue, a failure pushed back (REQ-DAT-026, REQ-DAT-038)', async () => {
    clerk.failing.add('user_fred');
    expect(await sweep()).toBe(1);
    expect(await erased('eva')).toBe(true);
    expect(library.deleted.sort()).toEqual([EVA_VIDEO, FRED_VIDEO].sort());
    expect(clerk.deleted).toEqual(['user_eva']);
    expect(await queued()).toEqual([{ ref: 'user_fred', attempts: 1 }]);
    expect(logs.at(-1)).toMatchObject({
      task: 'pending-deletions',
      selected: 4,
      deleted: 3,
      failed: 1,
    });
  });

  it('doesn’t try a pushed-back row again before its time, and does once it’s due (REQ-DAT-026)', async () => {
    clerk.failing.clear();
    expect(await sweep()).toBe(0);
    expect(logs.at(-1)).toMatchObject({
      task: 'pending-deletions',
      selected: 0,
    });
    expect(clerk.deleted).toEqual(['user_eva']);

    await run(
      migrator,
      `UPDATE pendingDeletion SET nextAttemptAt = time::now()`,
    );
    expect(await sweep()).toBe(0);
    expect(clerk.deleted).toEqual(['user_eva', 'user_fred']);
    expect(await queued()).toEqual([]);
  });

  it('can see and change nothing of the queue but its retries', async () => {
    await run(
      housekeeping,
      `CREATE pendingDeletion CONTENT { kind: 'clerk_user', ref: 'user_x' }`,
    );
    expect(await queued()).toEqual([]);
  });
});

/**
 * Startup with Clerk's key unreadable (Codex review, round 2): the Bunny
 * deletions don't need Clerk, so they still go; only the Clerk deletions wait, and the run
 * reports the key as an error and answers 1.
 */
describe('housekeeping startup without Clerk’s or Bunny’s key', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  const PROJECT = 'heisreal-test';
  const secret = (id: string) =>
    `projects/${PROJECT}/secrets/${id}/versions/latest`;
  const GUS_VIDEO = guid();
  const HAL_VIDEO = guid();
  const HAL_PICTURE = `stories/hal_video/${'e'.repeat(32)}.webp`;
  const FOLDERS = ['stories/gus_video/', 'stories/hal_video/'];

  const disabled = () => {
    throw new Error(
      '9 FAILED_PRECONDITION: Secret Version is in DISABLED state.',
    );
  };
  /**
   * Secret Manager, in memory: the DB password reads; Clerk's and Bunny's keys and the images
   * zone's password as given.
   */
  const start = (
    clerkKey: () => string,
    bunnyKey = () => 'bunny-key',
    zonePassword: () => string = disabled,
  ) => {
    const payloads: Record<string, string> = {
      [secret('surreal-password-housekeeping')]:
        t.servicePasswords.get('housekeeping') ?? '',
    };
    const client = {
      accessSecretVersion: async ({ name }: { name: string }) => [
        {
          payload: {
            data:
              name === secret('clerk-secret-key')
                ? clerkKey()
                : name === secret('bunny-stream-api-key')
                  ? bunnyKey()
                  : name === secret('bunny-storage-password')
                    ? zonePassword()
                    : payloads[name],
          },
        },
      ],
    } as unknown as SecretAccessor;
    const library = new FakeLibrary([
      story(GUS_VIDEO, ago(1)),
      story(HAL_VIDEO, ago(1)),
    ]);
    const clerkMade: string[] = [];
    const zone = new FakeZone();
    const zoneMade: { name: string; host: string }[] = [];
    const logs: Record<string, unknown>[] = [];
    const exitCode = startHousekeeping({
      config: {
        project: PROJECT,
        database: {
          url: t.url,
          namespace: t.namespace,
          database: t.database,
          username: 'housekeeping',
          passwordSecret: 'surreal-password-housekeeping',
        },
        stream: { libraryId: '1', keySecret: 'bunny-stream-api-key' },
        clerkKeySecret: 'clerk-secret-key',
        images: {
          zone: 'test-zone',
          s3Host: 'uk-s3.storage.bunnycdn.com',
          passwordSecret: 'bunny-storage-password',
        },
        dryRun: false,
        maxDeletions: 50,
        run: 'nightly',
        mediaJobTopics: null,
      },
      secrets: new SecretsService(client, PROJECT),
      log: (entry) => logs.push(entry),
      stream: () => library,
      clerk: (key) => {
        clerkMade.push(key);
        throw new Error('Clerk must not be used');
      },
      images: ({ name, host }) => {
        zoneMade.push({ name, host });
        return zone;
      },
    });
    return { exitCode, library, logs, clerkMade, zone, zoneMade };
  };
  const queued = () =>
    rows<{ kind: string; ref: string; attempts: number }>(
      migrator,
      `SELECT kind, ref, attempts FROM pendingDeletion ORDER BY ref`,
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    const apiUser = await t.service('api_user');
    await createPeople(t, { gus: 'user_gus', hal: 'user_hal' });
    await trustSubmitters(t, 'gus', 'hal');
    for (const [who, video] of [
      ['gus', GUS_VIDEO],
      ['hal', HAL_VIDEO],
    ]) {
      const person = await t.person(`user_${who}`);
      await agreeAll(person);
      await createDraft(person, `${who}_video`, 'video');
      expect(
        await grantUpload(apiUser, {
          video,
          story: `${who}_video`,
          person: who,
          version: 1,
        }),
      ).not.toHaveProperty('error');
    }
    expect(
      await grantImage(apiUser, {
        story: 'hal_video',
        person: 'hal',
        version: 2,
        path: HAL_PICTURE,
      }),
    ).not.toHaveProperty('error');
    // Gus and Hal deleted their accounts, and all their deletions wait.
    for (const who of ['gus', 'hal']) {
      await run(apiUser, ERASE_ACCOUNT, {
        clerkUserId: `user_${who}`,
        reason: 'account_deleted',
      });
    }
  });
  afterAll(() => t?.close());

  // First: the later cases delete the videos this one leaves queued.
  it('with no usable Bunny key either, leaves the video deletions queued, untried', async () => {
    const { exitCode, library, logs, zone } = start(disabled, () => '');
    expect(await exitCode).toBe(1);
    expect(logs[0]).toEqual({
      severity: 'ERROR',
      message: expect.any(String),
      error: expect.stringContaining('bunny-stream-api-key'),
    });
    expect(logs[2]).toEqual({
      severity: 'ERROR',
      message: expect.any(String),
      error: expect.stringContaining('bunny-storage-password'),
    });
    expect(logs[3]).toMatchObject({
      stream: false,
      clerk: false,
      images: false,
    });
    // Axiom's field budget (libs/logging fields.ts): the start-up line, the key errors and every
    // chore's line carry only listed fields.
    expect(unlistedLogFields(logs)).toEqual([]);
    expect(zone.deleted).toEqual([]);
    expect(
      await rows(migrator, `SELECT VALUE status = 'deleted' FROM user:gus`),
    ).toEqual([true]);
    expect(library.deleted).toEqual([]);
    expect(await queued()).toEqual(
      expect.arrayContaining([
        { kind: 'bunny_video', ref: GUS_VIDEO, attempts: 0 },
        { kind: 'bunny_video', ref: HAL_VIDEO, attempts: 0 },
        { kind: 'image', ref: FOLDERS[0], attempts: 0 },
        { kind: 'image', ref: FOLDERS[1], attempts: 0 },
        { kind: 'clerk_user', ref: 'user_gus', attempts: 0 },
        { kind: 'clerk_user', ref: 'user_hal', attempts: 0 },
      ]),
    );
  });

  it('with no enabled version of the key, deletes at Bunny, and leaves Clerk’s deletions queued, untried', async () => {
    const { exitCode, library, logs, clerkMade } = start(disabled);
    expect(await exitCode).toBe(1);
    expect(logs[0]).toEqual({
      severity: 'ERROR',
      message: expect.any(String),
      error: expect.stringContaining('clerk-secret-key'),
    });
    expect(logs[2]).toMatchObject({ clerk: false, images: false });
    expect(clerkMade).toEqual([]);
    expect(
      await rows(migrator, `SELECT VALUE status = 'deleted' FROM user:gus`),
    ).toEqual([true]);
    expect(library.deleted.sort()).toEqual([GUS_VIDEO, HAL_VIDEO].sort());
    expect(await queued()).toEqual([
      ...FOLDERS.map((ref) => ({ kind: 'image', ref, attempts: 0 })),
      { kind: 'clerk_user', ref: 'user_gus', attempts: 0 },
      { kind: 'clerk_user', ref: 'user_hal', attempts: 0 },
    ]);
  });

  it('with a value that isn’t a Clerk key, does the same and never logs the value', async () => {
    const { exitCode, logs, clerkMade } = start(() => 'not-a-clerk-key');
    expect(await exitCode).toBe(1);
    expect(logs[0]).toMatchObject({ severity: 'ERROR' });
    expect(JSON.stringify(logs)).not.toContain('not-a-clerk-key');
    expect(clerkMade).toEqual([]);
    expect(await queued()).toHaveLength(4);
  });

  it('once the images zone’s password can be read, deletes the erased people’s picture folders, never logging the password', async () => {
    const { exitCode, logs, zone, zoneMade } = start(
      disabled,
      undefined,
      () => 'zone-password-value',
    );
    expect(await exitCode).toBe(1); // Clerk's key still can't be used
    expect(zoneMade).toEqual([
      { name: 'test-zone', host: 'uk-s3.storage.bunnycdn.com' },
    ]);
    expect(logs[1]).toMatchObject({ images: true });
    expect(zone.deleted.sort()).toEqual(FOLDERS);
    expect(JSON.stringify(logs)).not.toContain('zone-password-value');
    // Deleted, and their final passes still to come.
    expect((await queued()).map((r) => r.kind)).toEqual([
      'image',
      'image',
      'clerk_user',
      'clerk_user',
    ]);
  });
});

describe('housekeeping: accounts that never agreed to the terms (RQ-58)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let housekeeping: Surreal;
  const logs: Record<string, unknown>[] = [];
  const clerkDeleted: string[] = [];
  const clerk: ClerkUsers = {
    async delete(id: string) {
      clerkDeleted.push(id);
    },
  };
  const nightly = (over: Partial<TaskContext> = {}) =>
    runTasks(
      CHORES,
      {
        db: housekeeping,
        stream: null,
        clerk: null,
        dryRun: false,
        maxDeletions: 50,
        now: NOW,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  const users = () =>
    rows(
      migrator,
      `SELECT record::id(id) AS id, status, clerkUserId FROM user ORDER BY id`,
    );
  const chore = () =>
    logs.filter((l) => l['task'] === 'never-agreed-accounts').at(-1);

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    housekeeping = await t.service('housekeeping');
    // As a data load may (a system user sets createdAt): two accounts that never agreed, 31 days
    // old; one 29 days old; one that agreed only to a version since replaced.
    await run(
      migrator,
      `CREATE user:ida SET clerkUserId = 'user_ida', createdAt = time::now() - 31d;
       CREATE user:jon SET clerkUserId = 'user_jon', createdAt = time::now() - 45d;
       CREATE user:kim SET clerkUserId = 'user_kim', createdAt = time::now() - 29d;
       CREATE user:lea SET clerkUserId = 'user_lea', createdAt = time::now() - 400d,
         termsOfUse = termsOfUseAgreement:0, termsOfUseAgreedAt = time::now() - 399d;`,
    );
    await run(
      await t.service('api_admin'),
      `CREATE termsOfUseAgreement:1 CONTENT { content: 'Terms one', publishedBy: user:legal_admin }`,
    );
  });
  afterAll(() => t?.close());

  it('in a dry run, only reports the accounts it would erase, oldest first', async () => {
    expect(await nightly({ dryRun: true })).toBe(0);
    expect(chore()).toMatchObject({
      dryRun: true,
      selected: 2,
      deleted: 0,
      ids: ['jon', 'ida'],
    });
    expect((await users()).filter((u) => u['status'] === 'deleted')).toEqual(
      [],
    );
  });

  it('erases them at most maxDeletions a night: the stub, the tombstone and the Clerk account queued (REQ-CON-051)', async () => {
    expect(await nightly({ maxDeletions: 1 })).toBe(0);
    expect(chore()).toMatchObject({ deleted: 1, more: true, ids: ['jon'] });
    expect(await nightly()).toBe(0);
    expect(chore()).toMatchObject({ deleted: 1, more: false, ids: ['ida'] });
    expect(await users()).toEqual([
      { id: 'ida', status: 'deleted' },
      { id: 'jon', status: 'deleted' },
      { id: 'kim', status: 'active', clerkUserId: 'user_kim' },
      { id: 'lea', status: 'active', clerkUserId: 'user_lea' },
    ]);
    expect(
      (
        await rows(migrator, 'SELECT VALUE record::id(id) FROM erasedIdentity')
      ).sort(),
    ).toEqual(
      ['user_ida', 'user_jon']
        .map((c) => createHash('sha256').update(c).digest('hex'))
        .sort(),
    );
    expect(
      await rows(
        migrator,
        'SELECT kind, ref FROM pendingDeletion ORDER BY ref',
      ),
    ).toEqual([
      { kind: 'clerk_user', ref: 'user_ida' },
      { kind: 'clerk_user', ref: 'user_jon' },
    ]);
    // The log names user record ids only, never a Clerk id.
    expect(JSON.stringify(logs)).not.toMatch(/user_(ida|jon|kim|lea)/);
  });

  it('with Clerk’s key, the same night’s queued deletions remove the Clerk accounts', async () => {
    expect(await nightly({ clerk })).toBe(0);
    expect(clerkDeleted.sort()).toEqual(['user_ida', 'user_jon']);
    expect(await rows(migrator, 'SELECT * FROM pendingDeletion')).toEqual([]);
    expect(chore()).toMatchObject({ selected: 0, deleted: 0 });
  });
});

// Axiom's field budget (libs/logging fields.ts): a chore's line when some deletions failed and when
// it failed outright (with the shared retry_limit fields) carries only listed fields.
describe("housekeeping: a failing chore's log fields", () => {
  it('lists every field of the failed-deletions and failed-chore lines', async () => {
    const logs: Record<string, unknown>[] = [];
    const ctx = { dryRun: false, maxDeletions: 50, now: new Date() };
    const code = await runTasks(
      [
        {
          name: 'some-failed',
          run: async () => ({
            selected: ['a', 'b'],
            deleted: ['a'],
            failed: ['b'],
            more: false,
          }),
        },
        {
          name: 'threw',
          run: async () => {
            throw new Error('down');
          },
        },
      ],
      ctx as unknown as TaskContext,
      (entry) => logs.push(entry),
    );
    expect(code).toBe(1);
    expect(logs.map((l) => l['event'])).toEqual(['retry_limit', 'retry_limit']);
    expect(unlistedLogFields(logs)).toEqual([]);
  });
});
