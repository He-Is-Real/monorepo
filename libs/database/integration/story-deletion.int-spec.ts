import { RecordId, type Surreal, type SurrealQueryable } from 'surrealdb';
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
  ERASE,
  grantImage,
  grantUpload,
  step,
  submit,
} from './support/world';

/**
 * Deleting a story deletes its files' records whole, the transcript and captions with them (TC19),
 * whoever deletes it, in the story's own delete. The upload limits count from uploadLog, which
 * holds no link to the story or its files, so they are the same after a delete or a replaced file.
 */
describe('a deleted story’s file records, and the upload limits after it (TC19)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let admin: Surreal;
  let apiUser: Surreal;
  let workflow: Surreal;
  let housekeeping: Surreal;

  async function person(p: string, trusted = false): Promise<Surreal> {
    await createPeople(t, { [p]: `user_${p}` });
    if (trusted) await trustSubmitters(t, p);
    const s = await t.person(`user_${p}`);
    await agreeAll(s);
    return s;
  }
  let n = 0;
  const vid = () => `0f0e0d0c-0b0a-4908-8719-${String(++n).padStart(12, '0')}`;
  const version = async (id: string) =>
    (
      await rows<number>(
        migrator,
        `SELECT VALUE version FROM type::record('story', $id)`,
        { id },
      )
    )[0];
  const upload = async (p: string, story: string) => {
    const video = vid();
    const granted = await grantUpload(apiUser, {
      video,
      story,
      person: p,
      version: await version(story),
    });
    return { video, granted };
  };
  const picture = async (p: string, story: string, name: string) =>
    grantImage(apiUser, {
      story,
      person: p,
      version: await version(story),
      name,
      expectedImage: (
        await rows<string | null>(
          migrator,
          `SELECT VALUE IF image != NONE { record::id(image.file) } FROM type::record('story', $story)`,
          { story },
        )
      )[0],
    });
  const error = (o: { ok: boolean; error?: string }) => (o.ok ? '' : o.error);
  const hex = (c: string) => c.repeat(32);

  /** A video story with a picture, a replaced video, words on both videos and a media job. */
  async function story(s: Surreal, p: string, id: string) {
    await draft(s, id, { primaryFormat: 'video', body: undefined });
    const files: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { video, granted } = await upload(p, id);
      expect(granted).toMatchObject({ ok: true });
      files.push(video);
      await run(
        workflow,
        `UPDATE type::record('storyFile', $video) SET
           transcript = [{ startMs: 0, text: 'The words I said.' }],
           captions = { language: 'en', vtt: 'WEBVTT' }`,
        { video },
      );
    }
    expect(await picture(p, id, hex('a'))).toMatchObject({ ok: true });
    await run(
      apiUser,
      `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
      { video: files[1] },
    );
    expect(await held(id)).toMatchObject({ files: 3, transcripts: 2, jobs: 1 });
  }
  /** What is left of a story and its files, whoever asks. */
  const held = async (id: string) =>
    (
      await rows<Record<string, number>>(
        migrator,
        `LET $s = type::record('story', $id);
         LET $f = (SELECT id, transcript, captions FROM storyFile WHERE story = $s);
         RETURN { story: count(SELECT id FROM $s), files: count($f),
           transcripts: count($f.filter(|$r| $r.transcript != NONE)),
           captions: count($f.filter(|$r| $r.captions != NONE)),
           jobs: count(SELECT id FROM mediaJob WHERE reasons CONTAINS 'bunny_finished'
             AND file.story IN [$s, NONE]) };`,
        { id },
      )
    ).at(-1);
  const GONE = { story: 0, files: 0, transcripts: 0, captions: 0, jobs: 0 };

  const deleteStory = (who: SurrealQueryable, id: string) =>
    run(who, `DELETE type::record('story', $id)`, { id });

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    admin = await t.service('api_admin');
    apiUser = await t.service('api_user');
    workflow = await t.service('workflow');
    housekeeping = await t.service('housekeeping');
    await createPeople(t, { moderator: 'user_mod', admin: 'user_admin' });
  });
  afterAll(() => t?.close());

  describe('go with the story, transcript and captions included', () => {
    it('when its owner deletes it, and nobody else’s (REQ-DAT-031, REQ-DAT-046)', async () => {
      const ann = await person('ann', true);
      await story(ann, 'ann', 'ann_v');
      const bob = await person('bob', true);
      await draft(bob, 'bob_v', { primaryFormat: 'video', body: undefined });
      await upload('bob', 'bob_v');
      await deleteStory(ann, 'ann_v');
      expect(await held('ann_v')).toEqual(GONE);
      expect(await held('bob_v')).toMatchObject({ story: 1, files: 1 });
    });

    it('when an Admin deletes it (REQ-DAT-031, REQ-DAT-046)', async () => {
      const cat = await person('cat', true);
      await story(cat, 'cat', 'cat_v');
      await deleteStory(admin, 'cat_v');
      expect(await held('cat_v')).toEqual(GONE);
    });

    it('when the nightly clean-up deletes an old draft or a rejected story (REQ-DAT-001, REQ-DAT-004, REQ-DAT-046)', async () => {
      const dan = await person('dan', true);
      await story(dan, 'dan', 'dan_draft');
      await story(dan, 'dan', 'dan_no');
      await run(
        migrator,
        `UPDATE story:dan_draft SET updatedAt = time::now() - 200d`,
      );
      await submit(dan, 'dan_no');
      await step(migrator, 'dan_no', 'rejected', {
        actor: 'moderator',
        by: new RecordId('user', 'moderator'),
        comment: 'A note',
        at: new Date(Date.now() - 91 * 24 * 3600_000),
      });
      for (const id of ['dan_draft', 'dan_no']) {
        await deleteStory(housekeeping, id);
        expect(await held(id)).toEqual(GONE);
      }
    });

    it('when a system user deletes it (dev-seed)', async () => {
      const eve = await person('eve', true);
      await story(eve, 'eve', 'eve_v');
      await deleteStory(migrator, 'eve_v');
      expect(await held('eve_v')).toEqual(GONE);
    });

    it('when its owner’s account is erased, every video still queued for deletion and the upload record gone (REQ-DAT-037, REQ-DAT-038, REQ-DAT-046)', async () => {
      const fay = await person('fay', true);
      await story(fay, 'fay', 'fay_v');
      const videos = await rows<string>(
        migrator,
        `SELECT VALUE record::id(id) FROM storyFile WHERE story = story:fay_v AND format = 'video'`,
      );
      await run(apiUser, ERASE, {
        clerkUserId: 'user_fay',
        reason: 'account_deleted',
      });
      expect(await held('fay_v')).toEqual(GONE);
      expect(
        (
          await rows<string>(
            migrator,
            `SELECT VALUE ref FROM pendingDeletion WHERE kind = 'bunny_video'`,
          )
        ).sort(),
      ).toEqual(videos.sort());
      expect(
        await rows(
          migrator,
          'SELECT id FROM uploadLog WHERE person = user:fay',
        ),
      ).toEqual([]);
    });
  });

  describe('the upload limits count from uploadLog', () => {
    it('the weekly limit holds after deleting the story and after replacing its video; a picture never counts towards it (REQ-SHR-057, REQ-SHR-139)', async () => {
      const gus = await person('gus');
      await run(
        admin,
        `CREATE submitterLimits:gus SET user = user:gus, uploadsPer7Days = 2, changedBy = user:admin`,
      );
      await draft(gus, 'gus_1', { primaryFormat: 'video', body: undefined });
      expect((await upload('gus', 'gus_1')).granted).toMatchObject({
        ok: true,
      });
      for (const c of ['a', 'b', 'c']) {
        expect(await picture('gus', 'gus_1', hex(c))).toMatchObject({
          ok: true,
        });
      }
      expect((await upload('gus', 'gus_1')).granted).toMatchObject({
        ok: true,
      });
      const next = `RETURN fn::upload::next_allowed_at($auth, 'video')`;
      const before = await rows<string>(gus, next);
      expect(before).toHaveLength(1);
      expect(error((await upload('gus', 'gus_1')).granted)).toMatch(
        /limit_upload_weekly:/,
      );

      await deleteStory(gus, 'gus_1');
      expect(await rows(gus, next)).toEqual(before);
      await draft(gus, 'gus_2', { primaryFormat: 'video', body: undefined });
      expect(error((await upload('gus', 'gus_2')).granted)).toMatch(
        /limit_upload_weekly:/,
      );
      // A picture still can: only the hourly limit counts it.
      expect(await picture('gus', 'gus_2', hex('d'))).toMatchObject({
        ok: true,
      });
    });

    it('the hourly limit counts every file, pictures too, and holds after deleting the story (REQ-SHR-139)', async () => {
      const hal = await person('hal', true);
      await run(
        admin,
        `UPDATE submitterLimits:hal SET uploadRequestsPerHour = 2, changedBy = user:admin`,
      );
      await draft(hal, 'hal_1', { primaryFormat: 'video', body: undefined });
      expect((await upload('hal', 'hal_1')).granted).toMatchObject({
        ok: true,
      });
      expect(await picture('hal', 'hal_1', hex('a'))).toMatchObject({
        ok: true,
      });
      await deleteStory(hal, 'hal_1');
      await draft(hal, 'hal_2', { primaryFormat: 'video', body: undefined });
      expect(error((await upload('hal', 'hal_2')).granted)).toMatch(
        /limit_upload_hourly:/,
      );
      expect(error(await picture('hal', 'hal_2', hex('b')))).toMatch(
        /limit_upload_hourly:/,
      );
    });

    it('holds only who, when and the kind of file, and a refused upload leaves nothing (REQ-DAT-051)', async () => {
      const ivy = await person('ivy', true);
      await draft(ivy, 'ivy_1', { primaryFormat: 'video', body: undefined });
      await upload('ivy', 'ivy_1');
      await picture('ivy', 'ivy_1', hex('a'));
      // Stale version: refused.
      await grantUpload(apiUser, {
        video: vid(),
        story: 'ivy_1',
        person: 'ivy',
        version: 1,
      });
      const log = await rows<Record<string, unknown>>(
        migrator,
        'SELECT * FROM uploadLog WHERE person = user:ivy ORDER BY at',
      );
      expect(log.map((r) => r['format'])).toEqual(['video', 'image']);
      for (const r of log) {
        expect(Object.keys(r).sort()).toEqual(['at', 'format', 'id', 'person']);
      }
    });

    it('is read by its person and the services that apply the limits, and nobody writes it directly (REQ-ACS-011)', async () => {
      const jay = await person('jay', true);
      const kim = await person('kim', true);
      await draft(jay, 'jay_1', { primaryFormat: 'video', body: undefined });
      await upload('jay', 'jay_1');
      const mine = `SELECT VALUE id FROM uploadLog WHERE person = user:jay`;
      const logged = await rows(migrator, mine);
      expect(logged).toHaveLength(1);
      expect(await rows(jay, 'SELECT VALUE id FROM uploadLog')).toEqual(logged);
      for (const who of [apiUser, admin]) {
        expect(await rows(who, mine)).toEqual(logged);
      }
      for (const who of [kim, workflow, housekeeping]) {
        expect(await rows(who, mine)).toEqual([]);
      }
      for (const who of [jay, kim, admin, workflow, housekeeping]) {
        await outcome(
          who,
          `CREATE uploadLog CONTENT { person: user:jay, format: 'video' }`,
        );
        await outcome(
          who,
          `UPDATE uploadLog SET format = 'image' WHERE person = user:jay`,
        );
        await outcome(who, 'DELETE uploadLog WHERE person = user:jay');
      }
      expect(
        await rows(
          migrator,
          `SELECT VALUE format FROM uploadLog WHERE person = user:jay`,
        ),
      ).toEqual(['video']);
    });

    it('two overlapping uploads by one person conflict, so both can’t take the last place', async () => {
      const lee = await person('lee');
      await run(
        admin,
        `CREATE submitterLimits:lee SET user = user:lee, uploadsPer7Days = 1, changedBy = user:admin`,
      );
      for (const id of ['lee_1', 'lee_2'])
        await draft(lee, id, { primaryFormat: 'video', body: undefined });
      const a = await apiUser.beginTransaction();
      const b = await apiUser.beginTransaction();
      for (const [tx, id] of [
        [a, 'lee_1'],
        [b, 'lee_2'],
      ] as const) {
        expect(
          await grantUpload(tx, {
            video: vid(),
            story: id,
            person: 'lee',
            version: 1,
          }),
        ).toMatchObject({ ok: true });
      }
      await a.commit();
      await expect(b.commit()).rejects.toThrow(/conflict|retried/i);
      expect(error((await upload('lee', 'lee_2')).granted)).toMatch(
        /limit_upload_weekly:/,
      );
    });
  });
});
