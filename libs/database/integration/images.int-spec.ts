import type { Surreal } from 'surrealdb';
import {
  createPeople,
  agreeAll,
  outcome,
  rows,
  run,
  TestDatabase,
} from './support/harness';
import { PENDING_DELETION_DONE } from '../src/lib/erasure';
import {
  draft,
  ERASE,
  grantImage,
  grantUpload,
  storyText,
} from './support/world';

/**
 * Images (M2 plan PR 10): a written story's image or an audio story's picture
 * is server-assigned like a video. api-user names the file `stories/<story>/<random>.webp` and
 * records its storyFile row (path = id, size) on its own login; the row's event points the draft
 * at it. Nothing else puts a picture on a story: the person's session may
 * only take it off.
 */
describe('images: server-assigned, in the story’s own folder, only through a grant (D65, D80)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let workflow: Surreal;

  async function person(p: string): Promise<Surreal> {
    await createPeople(t, { [p]: `user_${p}` });
    const s = await t.person(`user_${p}`);
    await agreeAll(s);
    return s;
  }
  const image = async (id: string) =>
    (
      await rows<{ version: number; image?: Record<string, unknown> }>(
        migrator,
        // The picture as the story shows it (through its pointer).
        `SELECT version, IF image != NONE { {
             path: record::id(image.file), width: image.file.width, height: image.file.height,
             processing: image.file.processing } } AS image
         FROM type::record('story', $id)`,
        { id },
      )
    )[0];
  const error = (o: { ok: boolean; error?: string }) => (o.ok ? '' : o.error);
  const hex = (n: number) => String(n).padStart(32, '0');

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    workflow = await t.service('workflow');
  });
  afterAll(() => t?.close());

  it('puts the granted image on a written, audio or video draft, and processing never overwrites it', async () => {
    const ann = await person('ann');
    await draft(ann, 'ann_w');
    expect(
      await grantImage(apiUser, { story: 'ann_w', person: 'ann', version: 1 }),
    ).toMatchObject({ ok: true });
    expect(await image('ann_w')).toEqual({
      version: 2,
      image: {
        path: `stories/ann_w/${'a'.repeat(32)}.webp`,
        width: 900,
        height: 1200,
      },
    });

    // An audio story's picture (it becomes the clip's thumbnail).
    await draft(ann, 'ann_a', { primaryFormat: 'audio', body: undefined });
    expect(
      await grantImage(apiUser, {
        story: 'ann_a',
        person: 'ann',
        version: 1,
        width: 1280,
        height: 720,
      }),
    ).toMatchObject({ ok: true });
    expect((await image('ann_a')).image).toMatchObject({ width: 1280 });

    // A video's own thumbnail (Joel, 2026-10-30), in place of Bunny's.
    await draft(ann, 'ann_v', { primaryFormat: 'video', body: undefined });
    expect(
      await grantImage(apiUser, {
        story: 'ann_v',
        person: 'ann',
        version: 1,
        width: 1280,
        height: 720,
      }),
    ).toMatchObject({ ok: true });
    // Processing (workflow, as the media-ready step will run) can never overwrite it: not the
    // story's pointer, nor the picture's size on its row.
    for (const set of [
      `image = { file: storyFile:⟨x/thumbnail_1.jpg⟩ }`,
      `image.file = storyFile:⟨x/thumbnail_1.jpg⟩`,
      `image = NONE`,
    ]) {
      await run(workflow, `UPDATE story:ann_v SET ${set}`);
    }
    await run(
      workflow,
      `UPDATE storyFile:⟨stories/ann_v/${'a'.repeat(32)}.webp⟩ SET width = 1080, height = 1920`,
    );
    expect((await image('ann_v')).image).toMatchObject({
      path: `stories/ann_v/${'a'.repeat(32)}.webp`,
      width: 1280,
    });
  });

  it('refuses an image path outside the story’s own folder, or not named as api-user names it', async () => {
    const bob = await person('bob');
    const cat = await person('cat');
    await draft(bob, 'bob_w');
    await draft(cat, 'cat_w');
    for (const path of [
      `stories/cat_w/${hex(1)}.webp`, // another story's folder
      `stories/bob_w/../cat_w/${hex(2)}.webp`,
      `stories/bob_w/sub/${hex(3)}.webp`,
      `${hex(4)}.webp`,
      `site-assets/${hex(5)}.webp`,
      `stories/bob_w/${hex(6)}.jpg`,
      `stories/bob_w/not-a-random-name-at-all-000000000.webp`,
    ]) {
      expect(
        error(
          await grantImage(apiUser, {
            story: 'bob_w',
            person: 'bob',
            version: 1,
            path,
          }),
        ),
      ).toMatch(/upload_refused: an image goes in its story’s own folder/);
    }
    expect((await image('bob_w')).image).toBeUndefined();
    expect(
      await rows(migrator, 'SELECT id FROM storyFile WHERE person = user:bob'),
    ).toEqual([]);
  });

  it('keeps a picture’s path in its story’s own folder whoever writes it, and a story points only at its own files', async () => {
    const dee = await person('dee');
    await draft(dee, 'dee_w');
    await draft(dee, 'dee_x');
    expect(
      await grantImage(apiUser, { story: 'dee_x', person: 'dee', version: 1 }),
    ).toMatchObject({ ok: true });
    const other = `stories/dee_x/${'a'.repeat(32)}.webp`; // dee_x's real file
    const row = (who: Surreal, path: string) =>
      run(
        who,
        `CREATE type::record('storyFile', $path) CONTENT { story: story:dee_w,
           person: user:dee, format: 'image', contentType: 'image/webp', sizeBytes: 1000,
           width: 900, height: 1200, storyVersion: 1 }`,
        { path },
      );
    // A system user (dev-seed's, which may write anything else) is refused a picture's row
    // outside its story's folder; dev-seed's own fixed files are the one exception.
    for (const path of [
      `stories/dee_w/../dee_x/${hex(7)}.webp`,
      `stories/dee_w/sub/${hex(8)}.webp`,
      `site-assets/${hex(9)}.webp`,
    ]) {
      await expect(row(migrator, path)).rejects.toThrow(/own folder/);
    }
    expect(await row(migrator, 'dev-seed/image-01.webp')).toHaveLength(1);
    // Nobody but a system user points a story at a file: not the person, not another service
    // (their writes to the pointer are dropped), so dee_w can't show dee_x's picture.
    for (const who of [dee, apiUser, workflow]) {
      await run(
        who,
        `UPDATE story:dee_w SET image = { file: type::record('storyFile', $other) }`,
        { other },
      ).catch(() => undefined);
      expect((await image('dee_w')).image).toBeUndefined();
    }
  });

  it('refuses another type, too big, or the wrong shape or size (REQ-SHR-138)', async () => {
    const dan = await person('dan');
    await draft(dan, 'dan_w');
    const cases: [Partial<Parameters<typeof grantImage>[1]>, RegExp][] = [
      [{ contentType: 'image/jpeg' }, /an image is a WebP/],
      [{ sizeBytes: 3_145_729 }, /limit_upload_size:/], // over the default 3 MiB
      [{ width: 3700, height: 1200 }, /pixel size or shape/], // wider than 3:1
      [{ width: 4097, height: 4000 }, /pixel size or shape/],
    ];
    for (const [g, refused] of cases) {
      expect(
        error(
          await grantImage(apiUser, {
            story: 'dan_w',
            person: 'dan',
            version: 1,
            ...g,
          }),
        ),
      ).toMatch(refused);
    }
    expect((await image('dan_w')).image).toBeUndefined();
  });

  it('takes a picture of any size from 1 pixel up (Joel 2026-11-21, thumbnail crop TC-7: no smallest size; REQ-SHR-067)', async () => {
    const sam = await person('sam');
    await draft(sam, 'sam_w');
    expect(
      await grantImage(apiUser, {
        story: 'sam_w',
        person: 'sam',
        version: 1,
        width: 16,
        height: 16,
      }),
    ).toMatchObject({ ok: true });
    expect((await image('sam_w')).image).toMatchObject({
      width: 16,
      height: 16,
    });
    expect(
      await grantImage(apiUser, {
        story: 'sam_w',
        person: 'sam',
        version: 2,
        name: 'b'.repeat(32),
        width: 1,
        height: 1,
        expectedImage: `stories/sam_w/${'a'.repeat(32)}.webp`,
      }),
    ).toMatchObject({ ok: true });
    expect((await image('sam_w')).image).toMatchObject({ width: 1, height: 1 });
  });

  it('the largest picture file is the admin’s setting: 3 MiB to start, 200 KiB to 7,080,000 bytes, for everyone (Joel, 2026-11-20; MA4 D; REQ-SHR-060, REQ-SHR-061)', async () => {
    await createPeople(t, { imgadmin: 'user_imgadmin' });
    const admin = await t.service('api_admin');
    // With the longest picture upload it needs at 200 bytes a second (MA4 D), never shorter
    // than the default.
    const set = (imageMaxBytes: unknown, who: Surreal = admin) =>
      outcome(
        who,
        `UPDATE submissionSettings:current SET imageMaxBytes = $imageMaxBytes,
           imageMaxUploadSeconds = math::max([16200, math::min([35400, <int> math::ceil($imageMaxBytes * 0.005)])]),
           changedBy = user:imgadmin`,
        { imageMaxBytes },
      );
    const max = async () =>
      (
        await rows<number>(
          migrator,
          'RETURN fn::upload::image_limits().maxBytes',
        )
      )[0];
    expect(await max()).toBe(3_145_728);

    const pia = await person('pia');
    await draft(pia, 'pia_w');
    const grant = (version: number, sizeBytes: number, name: string) =>
      grantImage(apiUser, {
        story: 'pia_w',
        person: 'pia',
        version,
        sizeBytes,
        name,
        expectedImage:
          version === 1 ? null : `stories/pia_w/${hex(version - 1)}.webp`,
      });
    try {
      // Only api-admin changes it, within its range; nobody else at all.
      for (const who of [pia, apiUser, workflow]) {
        await set(204_800, who);
      }
      expect(await max()).toBe(3_145_728);
      for (const out of [204_799, 7_080_001, 20_971_520, 1.5, '300000']) {
        expect((await set(out)).ok, String(out)).toBe(false);
      }
      expect(await max()).toBe(3_145_728);

      // Exactly the limit is taken; a byte over isn't. Lowered, it holds from the next upload.
      expect(await grant(1, 3_145_728, hex(1))).toMatchObject({ ok: true });
      expect((await set(204_800)).ok).toBe(true);
      expect(error(await grant(2, 204_801, hex(2)))).toMatch(
        /limit_upload_size:/,
      );
      expect(await grant(2, 204_800, hex(2))).toMatchObject({ ok: true });

      // A trusted submitter gets no bigger pictures (the same for everyone).
      await run(
        admin,
        `UPSERT submitterLimits:pia SET user = user:pia, trusted = true, changedBy = user:imgadmin`,
      );
      expect(error(await grant(3, 204_801, hex(3)))).toMatch(
        /limit_upload_size:/,
      );
      expect((await set(7_080_000)).ok).toBe(true);
      expect(await grant(3, 7_080_000, hex(3))).toMatchObject({ ok: true });
    } finally {
      expect((await set(3_145_728)).ok).toBe(true);
    }
  });

  it('puts an image on a story only through a grant: the person may only remove it', async () => {
    const eve = await person('eve');
    const fay = await person('fay');
    await draft(eve, 'eve_w');
    await draft(fay, 'fay_w');
    await grantImage(apiUser, {
      story: 'fay_w',
      person: 'fay',
      version: 1,
      name: hex(7),
    });
    const fays = `stories/fay_w/${hex(7)}.webp`;

    // The person's session: not on create, not by update, not even a path granted to them.
    await draft(eve, 'eve_w2', {
      image: { path: fays, width: 900, height: 1200 },
    });
    expect((await image('eve_w2')).image).toBeUndefined();
    for (const set of [
      `image = { path: '${fays}', width: 900, height: 1200 }`,
      `image = { path: 'stories/eve_w/${hex(8)}.webp', width: 900, height: 1200 }`,
    ]) {
      await run(eve, `UPDATE story:eve_w SET ${set}`);
      expect((await image('eve_w')).image).toBeUndefined();
    }

    expect(
      await grantImage(apiUser, {
        story: 'eve_w',
        person: 'eve',
        version: (await image('eve_w')).version,
        name: hex(9),
      }),
    ).toMatchObject({ ok: true });
    const eves = `stories/eve_w/${hex(9)}.webp`;
    for (const set of [
      `image.path = '${fays}'`,
      `image = { path: '${fays}', width: 900, height: 1200 }`,
      `image.width = 3000`,
    ]) {
      await run(eve, `UPDATE story:eve_w SET ${set}`);
      expect((await image('eve_w')).image).toMatchObject({
        path: eves,
        width: 900,
      });
    }
    // Workflow (processing) can't swap the file either.
    await run(workflow, `UPDATE story:eve_w SET image.path = '${fays}'`);
    expect((await image('eve_w')).image).toMatchObject({ path: eves });

    // No description is stored (Joel, 2026-11-14); the person may remove the image.
    await run(eve, `UPDATE story:eve_w SET image.alt = 'Our church at dawn'`);
    expect(await rows(migrator, `SELECT VALUE image FROM story:eve_w`)).toEqual(
      [{ file: expect.anything() }],
    );
    await run(eve, `UPDATE story:eve_w SET image = NONE`);
    expect((await image('eve_w')).image).toBeUndefined();
  });

  it('a new image replaces the old one, starts processing again and counts per hour, never towards the weekly limit (Joel, 2026-10-30; REQ-SHR-057, REQ-SHR-139)', async () => {
    const gus = await person('gus');
    await draft(gus, 'gus_w');
    await grantImage(apiUser, {
      story: 'gus_w',
      person: 'gus',
      version: 1,
      name: hex(10),
    });
    await run(
      workflow,
      `UPDATE storyFile:⟨stories/gus_w/${hex(10)}.webp⟩ SET processing = 'ready'`,
    );
    expect((await image('gus_w')).image).toMatchObject({ processing: 'ready' });
    // Processing writes the file's row, and steps the story's version (what its owner reads
    // changed: the ETag): version 3.
    await grantImage(apiUser, {
      story: 'gus_w',
      person: 'gus',
      version: 3,
      name: hex(11),
      expectedImage: `stories/gus_w/${hex(10)}.webp`,
    });
    expect((await image('gus_w')).image).toEqual({
      path: `stories/gus_w/${hex(11)}.webp`,
      width: 900,
      height: 1200,
    });
    // The old row stays, detached, until the clean-up deletes its file. Both uploads count.
    expect(
      await rows(
        gus,
        'SELECT VALUE format FROM storyFile WHERE person = $auth ORDER BY at',
      ),
    ).toEqual(['image', 'image']);
    expect(
      await rows(
        gus,
        'SELECT VALUE format FROM uploadLog WHERE person = $auth ORDER BY at',
      ),
    ).toEqual(['image', 'image']);
    // The weekly limit is for video and audio files only: with one a week, gus's two pictures
    // leave room for a video, then a picture is still allowed and a second video isn't.
    await draft(gus, 'gus_v', { primaryFormat: 'video', body: undefined });
    await run(
      migrator,
      `UPSERT submitterLimits:gus CONTENT { user: user:gus, uploadsPer7Days: 1 }`,
    );
    const next = async (format: string) =>
      (
        await rows(gus, 'RETURN fn::upload::next_allowed_at($auth, $format)', {
          format,
        })
      )[0];
    expect((await next('video')) ?? null).toBeNull();
    expect(
      await grantUpload(apiUser, {
        video: '0f0e0d0c-0b0a-4908-8706-000000000001',
        story: 'gus_v',
        person: 'gus',
        version: 1,
      }),
    ).toMatchObject({ ok: true });
    expect(await next('video')).toEqual(expect.any(String));
    expect((await next('image')) ?? null).toBeNull();
    expect(
      await grantImage(apiUser, {
        story: 'gus_w',
        person: 'gus',
        version: (await image('gus_w')).version,
        name: hex(12),
        expectedImage: `stories/gus_w/${hex(11)}.webp`,
      }),
    ).toMatchObject({ ok: true });
    expect(
      error(
        await grantUpload(apiUser, {
          video: '0f0e0d0c-0b0a-4908-8706-000000000002',
          story: 'gus_v',
          person: 'gus',
          version: 2,
        }),
      ),
    ).toMatch(/limit_upload_weekly:/);
  });

  it('refuses a picture asked for while the story showed another one, whatever its version (Codex #140 round 3)', async () => {
    const hal = await person('hal');
    await draft(hal, 'hal_w');
    const first = `stories/hal_w/${hex(20)}.webp`;
    // A page that knew of no picture, while another tab put one on: refused, at the new version too.
    await grantImage(apiUser, {
      story: 'hal_w',
      person: 'hal',
      version: 1,
      name: hex(20),
      expectedImage: null,
    });
    const stale = {
      story: 'hal_w',
      person: 'hal',
      version: 2,
      name: hex(21),
      expectedImage: null,
    };
    expect(error(await grantImage(apiUser, stale))).toMatch(/image_changed:/);
    // Nothing changed, and nothing counted.
    expect(await image('hal_w')).toMatchObject({
      version: 2,
      image: { path: first },
    });
    expect(
      await rows(hal, 'SELECT VALUE id FROM storyFile WHERE person = $auth'),
    ).toHaveLength(1);
    // The person chose to replace the picture they were shown.
    expect(
      await grantImage(apiUser, { ...stale, expectedImage: first }),
    ).toMatchObject({ ok: true });
    // Taken off in another tab: a page that still shows it is refused.
    await run(hal, `UPDATE story:hal_w SET image = NONE`);
    expect(
      error(
        await grantImage(apiUser, {
          ...stale,
          version: 4,
          name: hex(22),
          expectedImage: `stories/hal_w/${hex(21)}.webp`,
        }),
      ),
    ).toMatch(/image_changed:/);
  });
});

/**
 * A deleted story's pictures (Codex #140 round 4): every picture of a story lives in
 * `stories/<its id>/`, so its delete queues that folder from the story row, whoever deletes it,
 * never from its upload grants (pruned after 7 days once no longer the picture). The row's last
 * try waits until a PUT link signed before the delete has expired.
 */
describe('a deleted story’s picture folder is queued from the story, never its grants (D82)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  const hex = (n: number) => String(n).padStart(32, '0');
  const queued = () =>
    rows<Record<string, unknown>>(
      migrator,
      `SELECT record::id(id) AS key, kind, ref,
         finalPassAt != NONE AND finalPassAt > at + 10h4m AND finalPassAt <= at + 10h5m AS waits
       FROM pendingDeletion ORDER BY ref`,
    );
  async function person(p: string): Promise<Surreal> {
    await createPeople(t, { [p]: `user_${p}` });
    const s = await t.person(`user_${p}`);
    await agreeAll(s);
    return s;
  }

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
  });
  afterAll(() => t?.close());
  afterEach(() => run(migrator, 'DELETE pendingDeletion'));

  it('erasure queues the folder of a picture whose row is gone (Codex #140 round 4)', async () => {
    const ivy = await person('ivy');
    await draft(ivy, 'ivy_w');
    await draft(ivy, 'ivy_x');
    // A picture uploaded, then taken off, then cleaned up (housekeeping's job,
    // housekeeping.int-spec.ts): its row is gone.
    expect(
      await grantImage(apiUser, {
        story: 'ivy_w',
        person: 'ivy',
        version: 1,
        name: hex(1),
      }),
    ).toMatchObject({ ok: true });
    await run(ivy, `UPDATE story:ivy_w SET image = NONE`);
    await run(migrator, `DELETE storyFile:⟨stories/ivy_w/${hex(1)}.webp⟩`);
    expect(
      await grantImage(apiUser, {
        story: 'ivy_x',
        person: 'ivy',
        version: 1,
        name: hex(2),
      }),
    ).toMatchObject({ ok: true });
    expect(
      await rows(migrator, `SELECT VALUE record::id(id) FROM storyFile`),
    ).toEqual([`stories/ivy_x/${hex(2)}.webp`]);

    const [, pending] = (
      await run(apiUser, ERASE, {
        clerkUserId: 'user_ivy',
        reason: 'account_deleted',
      })
    ).at(-2) as [unknown, string[]];
    const folders = [
      {
        key: 'image-ivy_w',
        kind: 'image',
        ref: 'stories/ivy_w/',
        waits: true,
      },
      {
        key: 'image-ivy_x',
        kind: 'image',
        ref: 'stories/ivy_x/',
        waits: true,
      },
    ];
    expect(await queued()).toEqual([
      ...folders,
      expect.objectContaining({ kind: 'clerk_user', ref: 'user_ivy' }),
    ]);
    // api-user tries them all straight after the commit.
    expect([...pending].sort()).toEqual(
      (await queued()).map((r) => r['key']).sort(),
    );
  });

  it('a person deleting their own story queues its folder, once', async () => {
    const jon = await person('jon');
    await draft(jon, 'jon_w');
    expect(
      await grantImage(apiUser, { story: 'jon_w', person: 'jon', version: 1 }),
    ).toMatchObject({ ok: true });
    await run(jon, `DELETE story:jon_w`);
    expect(await queued()).toEqual([
      { key: 'image-jon_w', kind: 'image', ref: 'stories/jon_w/', waits: true },
    ]);
    // Nobody else writes a picture row: not api-user, not housekeeping, not the person.
    const housekeeping = await t.service('housekeeping');
    for (const db of [apiUser, housekeeping, jon]) {
      await run(
        db,
        `CREATE pendingDeletion CONTENT { kind: 'image', ref: 'stories/bob_live/' }`,
      ).catch(() => undefined);
    }
    expect(await queued()).toHaveLength(1);
  });

  it('keeps a folder’s row until its final pass, past the slowest upload a PUT link allows, then lets it go', async () => {
    const kit = await person('kit');
    await draft(kit, 'kit_w');
    await run(kit, `DELETE story:kit_w`);
    const housekeeping = await t.service('housekeeping');
    // A delete before the final pass: the row stays, due again at its final pass, tries unchanged.
    for (const db of [apiUser, housekeeping]) {
      await run(db, PENDING_DELETION_DONE, { key: 'image-kit_w' });
      await run(db, `DELETE pendingDeletion:⟨image-kit_w⟩`).catch(
        () => undefined,
      );
      // Nor can a service bring the final pass forward.
      await run(
        db,
        `UPDATE pendingDeletion:⟨image-kit_w⟩ SET finalPassAt = time::now() - 1m`,
      ).catch(() => undefined);
    }
    expect(
      await rows(
        migrator,
        `SELECT attempts, nextAttemptAt = finalPassAt AS waiting,
           finalPassAt > time::now() + 10h4m AS later
         FROM pendingDeletion:⟨image-kit_w⟩`,
      ),
    ).toEqual([{ attempts: 0, waiting: true, later: true }]);
    // Once its final pass is due, the next delete is its last.
    await run(
      migrator,
      `UPDATE pendingDeletion:⟨image-kit_w⟩ SET finalPassAt = time::now() - 1s,
         nextAttemptAt = time::now() - 1s`,
    );
    await run(apiUser, PENDING_DELETION_DONE, { key: 'image-kit_w' });
    expect(await queued()).toEqual([]);
  });

  it('refuses a person or a service a story id whose folder is still queued, then allows it once done (Codex #140 round 6)', async () => {
    const lea = await person('lea');
    await draft(lea, 'lea_w');
    await run(lea, `DELETE story:lea_w`);
    await expect(draft(lea, 'lea_w')).rejects.toThrow(
      /picture folder is still being deleted/,
    );
    // api-user's login makes no story (its create is filtered out, nothing written).
    await run(
      apiUser,
      `CREATE story:lea_w CONTENT { themeRefs: [theme:common], submitter: user:lea, slug: 'lea_w2',
         title: 'Story lea_w',
         primaryFormat: 'written' }`,
    ).catch(() => undefined);
    expect(await rows(migrator, `SELECT VALUE id FROM story:lea_w`)).toEqual(
      [],
    );
    // Once its final pass has run, the row is gone and the id is free again.
    await run(
      migrator,
      `UPDATE pendingDeletion:⟨image-lea_w⟩ SET finalPassAt = time::now() - 1s`,
    );
    await run(apiUser, PENDING_DELETION_DONE, { key: 'image-lea_w' });
    expect(await queued()).toEqual([]);
    expect(await draft(lea, 'lea_w')).toHaveLength(1);
  });

  it('a system user may recreate a queued id; its next delete pushes the final pass later (Codex #140 round 6)', async () => {
    const max = await person('max');
    await draft(max, 'max_w');
    await run(max, `DELETE story:max_w`);
    // The first final pass is close (as if its wait were nearly up) and its row was tried.
    await run(
      migrator,
      `UPDATE pendingDeletion:⟨image-max_w⟩ SET finalPassAt = time::now() + 1m,
         nextAttemptAt = time::now() + 1h, attempts = 2`,
    );
    // dev-seed resets with the same ids, as a system user.
    await run(
      migrator,
      `CREATE story:max_w CONTENT { themeRefs: [theme:common], submitter: user:max, slug: 'max_w',
         title: 'Story max_w',
         body: $body, primaryFormat: 'written' }`,
      { body: storyText('max_w') },
    );
    expect(
      await rows(migrator, `SELECT VALUE record::id(id) FROM story:max_w`),
    ).toEqual(['max_w']);
    await run(migrator, `DELETE story:max_w`);
    const state = () =>
      rows(
        migrator,
        `SELECT attempts, nextAttemptAt <= time::now() AS due,
           finalPassAt > time::now() + 10h4m AS later
         FROM pendingDeletion:⟨image-max_w⟩`,
      );
    expect(await state()).toEqual([{ attempts: 2, due: true, later: true }]);
    // A delete before the new final pass keeps the row.
    await run(apiUser, PENDING_DELETION_DONE, { key: 'image-max_w' });
    expect(await state()).toEqual([{ attempts: 2, due: false, later: true }]);
  });
});
