import type { Surreal } from 'surrealdb';
import { rows, run, TestDatabase } from './support/harness';
import {
  answered,
  approve,
  buildWorld,
  MADE_UP_TRANSCRIPT,
  statusOf,
  step,
} from './support/world';

/**
 * Write scope (review round 1, finding 3): field-level write scope on `story`.
 *   workflow  → nothing on the story itself: processing writes its files' rows;
 *   api-admin → nothing on the story itself: moderation is its status log, never what the
 *     person wrote (moderators request changes), nor its files.
 * A field write outside the scope is silently dropped, so every test asserts the STORED state.
 */
describe('write scope on story fields (D41)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let admin: Surreal;
  let workflow: Surreal;
  const stored = async (id: string) =>
    (
      await rows<Record<string, unknown>>(
        migrator,
        `SELECT slug, title, body, bylineName, primaryFormat, themeRefs, mediaFile,
                image, currentStatus FROM type::record('story', $id)`,
        { id },
      )
    )[0];
  const file = async () =>
    (
      await rows<Record<string, unknown>>(
        migrator,
        `SELECT * OMIT at FROM ONLY storyFile:vidorig`,
      )
    )[0];

  const CONTENT_WRITES = [
    `title = 'Rewritten title'`,
    `body = 'Words the person never wrote'`,
    `bylineName = 'Someone else'`,
    `primaryFormat = 'audio'`,
    `image = { file: storyFile:⟨dev-seed/not-theirs.webp⟩ }`,
    `mediaFile = NONE`,
    `themeRefs = [theme:doubt]`,
    `slug = 'hijacked-slug'`,
  ];

  beforeAll(async () => {
    t = await TestDatabase.create();
    await buildWorld(t);
    migrator = await t.migrator();
    admin = await t.service('api_admin');
    workflow = await t.service('workflow');
    // A video story with its file as the person's upload would leave it (only video and
    // audio stories have one; a storyFile row the story points at).
    await run(
      migrator,
      `CREATE storyFile:vidorig CONTENT { story: story:bob_pending, person: user:bob,
         format: 'video', contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1,
         at: time::now() - 1d };
       UPDATE story:bob_pending SET primaryFormat = 'video', mediaFile = storyFile:vidorig;`,
    );
  });
  afterAll(() => t?.close());

  describe('workflow', () => {
    it.each(CONTENT_WRITES)(
      'cannot change testimony content or its files: SET %s (REQ-SHR-130)',
      async (set) => {
        const before = await stored('bob_pending');
        await run(workflow, `UPDATE story:bob_pending SET ${set}`);
        expect(await stored('bob_pending')).toEqual(before);
      },
    );

    it('cannot approve, reject or change status: no status entry, no pointer (R6)', async () => {
      for (const action of [
        'approved',
        'rejected',
        'changesRequested',
        'fileUnusable',
      ]) {
        await run(
          workflow,
          `CREATE storyStatusLog CONTENT { story: story:bob_pending, action: $action }`,
          { action },
        ).catch(() => undefined);
      }
      await run(workflow, `UPDATE story:bob_pending SET currentStatus = NONE`);
      expect(await statusOf(migrator, 'bob_pending')).toBe('pending');
    });

    it('writes the file’s processing facts on its row, never what api-user recorded', async () => {
      await run(
        workflow,
        `UPDATE storyFile:vidorig SET thumbnailPath = 'vidorig/thumbnail_1.jpg',
           lengthSeconds = 93, width = 1080, height = 1920, processing = 'ready',
           sizeBytes = 1, contentType = 'text/plain', story = story:bob_live`,
      ).catch(() => undefined);
      await run(
        workflow,
        `UPDATE storyFile:vidorig SET thumbnailPath = 'vidorig/thumbnail_1.jpg',
           lengthSeconds = 93, width = 1080, height = 1920, processing = 'ready',
           transcript = $transcript`,
        { transcript: MADE_UP_TRANSCRIPT },
      );
      expect(await file()).toMatchObject({
        story: 'story:bob_pending',
        sizeBytes: 1000,
        contentType: 'video/mp4',
        lengthSeconds: 93,
        width: 1080,
        height: 1920,
        processing: 'ready',
        thumbnailPath: 'vidorig/thumbnail_1.jpg',
      });
    });
  });

  it('a file’s real size is written by workflow alone, a whole number above 0, and isn’t public (REQ-MOD-180)', async () => {
    const size = async (db = migrator) =>
      (
        await rows<number | undefined>(
          db,
          `SELECT VALUE realSizeBytes FROM storyFile:vidorig`,
        )
      )[0];
    await run(workflow, `UPDATE storyFile:vidorig SET realSizeBytes = 5000`);
    for (const db of [
      admin,
      await t.person('user_bob'),
      await t.service('api_user'),
      await t.service('housekeeping'),
      await t.service('api_public_read'),
    ]) {
      await run(db, `UPDATE storyFile:vidorig SET realSizeBytes = 1`).catch(
        () => undefined,
      );
    }
    for (const bad of ['0', '-1', '1.5', `'5000'`]) {
      await expect(
        run(workflow, `UPDATE storyFile:vidorig SET realSizeBytes = ${bad}`),
      ).rejects.toThrow('realSizeBytes');
    }
    expect(await size()).toBe(5000);
    expect(await size(await t.person('user_bob'))).toBe(5000);
    // An upload's row is made without one, whatever api-user's login says.
    await run(
      await t.service('api_user'),
      `CREATE storyFile:sized CONTENT { story: story:bob_pending, person: user:bob,
         format: 'video', contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1,
         realSizeBytes: 1 }`,
    ).catch(() => undefined);
    expect(
      await rows(
        migrator,
        `SELECT VALUE realSizeBytes FROM storyFile WHERE realSizeBytes = 1`,
      ),
    ).toEqual([]);
  });

  describe('api_admin', () => {
    it.each(CONTENT_WRITES)(
      'cannot change testimony content or its files: SET %s (REQ-SHR-130)',
      async (set) => {
        const before = await stored('bob_pending');
        await run(admin, `UPDATE story:bob_pending SET ${set}`);
        expect(await stored('bob_pending')).toEqual(before);
      },
    );

    it('cannot write a file’s row', async () => {
      const before = await file();
      await run(
        admin,
        `UPDATE storyFile:vidorig SET processing = 'failed', thumbnailPath = 'admin.jpg'`,
      );
      expect(await file()).toEqual(before);
    });

    it('moderates by adding status entries only, and publishes exactly what the person wrote', async () => {
      await step(admin, 'bob_pending', 'changesRequested', {
        comment: 'Please add a little more detail',
      });
      expect(await statusOf(migrator, 'bob_pending')).toBe('editing');
      await step(await t.person('user_bob'), 'bob_pending', 'sent');
      await answered(workflow, 'bob_pending');
      await approve(admin, 'bob_pending');
      // What everyone reads is the story and its file: no copy api-admin could write.
      expect(await published()).toEqual(
        clip(93, 'vidorig/thumbnail_1.jpg', 1080, 1920),
      );
    });

    it('shows processing’s corrections of a published clip at once (R12: no copy to update)', async () => {
      // Workflow re-measures the approved clip (M7): the same file, so it stays public, with the
      // latest facts.
      await run(
        workflow,
        `UPDATE storyFile:vidorig SET lengthSeconds = 120, width = 720, height = 1280`,
      );
      expect(await published()).toEqual(clip(120, 'vidorig/thumbnail_1.jpg'));
    });

    it('leaves the hide and show-again working, with the latest facts on return (#61)', async () => {
      await run(
        workflow,
        `UPDATE storyFile:vidorig SET processing = 'processing'`,
      );
      expect(await published()).toEqual([]);
      await run(workflow, `UPDATE storyFile:vidorig SET lengthSeconds = 130`);
      expect(await published()).toEqual([]);
      await run(workflow, `UPDATE storyFile:vidorig SET processing = 'ready'`);
      expect(await published()).toEqual(clip(130, 'vidorig/thumbnail_1.jpg'));
    });

    function clip(
      lengthSeconds: number,
      thumbnailPath: string,
      width = 720,
      height = 1280,
    ) {
      return [
        {
          title: 'Story bob_pending',
          media: {
            id: 'storyFile:vidorig',
            format: 'video',
            thumbnailPath,
            width,
            height,
            lengthSeconds,
            transcript: MADE_UP_TRANSCRIPT,
          },
        },
      ];
    }
    /** What the public login reads of the story: never `processing`. */
    async function published() {
      return rows(
        await t.service('api_public_read'),
        'SELECT title, mediaFile.* AS media FROM story:bob_pending',
      );
    }
  });
});
