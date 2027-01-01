import {
  outcome,
  rows,
  run,
  type TestDatabase,
} from '@heisreal/database/integration-testing';
import { ERASE_ACCOUNT } from '@heisreal/database';
import { captionsWantedForVideo } from '@heisreal/story-cards/captions-store';
import type { Surreal } from 'surrealdb';
import { CAPTIONS_STORY, DATASET } from '../src/app/dataset';
import bunnyMedia from '../src/app/bunny-media.json';
import { type BunnyMedia, storyPicturePath } from '../src/app/media';
import { buildVars, fakeUploads, stepsFor } from '../src/app/plan';
import { reset, RESET_SQL } from '../src/app/seed';
import type { StaffAccount } from '../src/app/staff';
import { devDatabase } from '../testing';
import { nonsense, nonsenseMedia } from '../testing/nonsense';

/**
 * The dev-seed reset against SurrealDB 3.2.4 with the real schema, as the dev-only `dev_seed`
 * system user (EDITOR) that SurrealDB's startup init creates when OpenTofu's dev_seed_login is
 * on. Every event runs, so this is the test that the dummy dataset fits the schema: types and
 * shapes, text limits (the 200-character minimum), the status log's steps and
 * the approval gate. Uploads are stand-ins (fakeUploads) with the media spec's sizes.
 */
const vars = () => buildVars(DATASET, fakeUploads());
const approved = DATASET.stories.filter((s) => s.status === 'approved');

describe('dev-seed reset on SurrealDB (dev, the real agreement rules)', () => {
  let t: TestDatabase;
  let seeder: Surreal;

  beforeAll(async () => {
    ({ t, seeder } = await devDatabase({ environment: 'dev' }));
  });
  afterAll(() => t.close());

  it('loads the whole dataset (REQ-DEVS-004)', async () => {
    const summary = await reset(seeder, vars());
    const expected: Record<string, number> = {};
    // The database's state: a draft, a story sent back and one taken down are all `editing`.
    const state = (status: string) =>
      ['draft', 'sent_back'].includes(status) ? 'editing' : status;
    for (const s of DATASET.stories)
      expected[state(s.status)] = (expected[state(s.status)] ?? 0) + 1;
    expect(summary).toEqual({
      byStatus: expected,
      publicStories: approved.length,
      // One row per file a story uses: each story its own.
      files:
        DATASET.stories.filter((s) => s.media).length +
        DATASET.stories.filter((s) => s.image).length,
      statusEntries: DATASET.stories.reduce(
        (n, s) => n + stepsFor(s, new Date()).length,
        0,
      ),
      themes: DATASET.themes.length,
      fixturePeople: DATASET.people.length + 1,
    });
  });

  it('loads with the committed media record (the uploaded dev media)', async () => {
    const summary = await reset(
      seeder,
      buildVars(DATASET, bunnyMedia as BunnyMedia),
    );
    expect(summary.publicStories).toBe(approved.length);
    await reset(seeder, vars()); // back to the stand-ins for the tests below
  });

  it('is idempotent: a second reset gives the same data (REQ-DEVS-004)', async () => {
    const before = await rows(
      await t.migrator(),
      'SELECT id, slug, currentStatus.status AS status FROM story ORDER BY id',
    );
    await reset(seeder, vars());
    const after = await rows(
      await t.migrator(),
      'SELECT id, slug, currentStatus.status AS status FROM story ORDER BY id',
    );
    expect(after).toEqual(before);
  });

  it('every story fits the schema’s rules, approved ones the approval gate too', async () => {
    const migrator = await t.migrator();
    expect(
      await rows(
        migrator,
        'SELECT VALUE id FROM story WHERE fn::story::shape_problem($this) != NONE',
      ),
    ).toEqual([]);
    expect(
      await rows(
        migrator,
        "SELECT VALUE id FROM story WHERE currentStatus.status = 'approved' AND fn::story::approval_problem($this) != NONE",
      ),
    ).toEqual([]);
    // Nothing for the media worker: no seeded clip is checked again or made a picture video.
    expect(
      await rows(migrator, 'SELECT VALUE id FROM mediaJob WHERE doneAt = NONE'),
    ).toEqual([]);
  });

  it('leaves the nightly run captions for each published video and audio story, and none for another (REQ-TRN-022)', async () => {
    const uploads = fakeUploads();
    const housekeeping = await t.service('housekeeping');
    for (const { slug, status, media } of DATASET.stories) {
      const videoId = media && uploads.clips[media.clip]?.videoId;
      if (!media || !videoId || media.placeholder) continue;
      const wanted = await captionsWantedForVideo(housekeeping, videoId);
      expect(wanted, slug).toEqual({
        videoId,
        captions: status === 'approved' ? media.captions : null,
      });
    }
  });

  it('gives every story its own file rows; the stories never public share no upload, through placeholders (R12; Codex, #188 review)', async () => {
    const migrator = await t.migrator();
    // A story points only at its own rows: no row is pointed at by two stories.
    expect(
      await rows(
        migrator,
        `SELECT VALUE id FROM story WHERE (mediaFile != NONE AND mediaFile.story != id)
           OR (image != NONE AND image.file.story != id)`,
      ),
    ).toEqual([]);
    expect(
      await rows(
        migrator,
        `SELECT record::id(id) AS story, record::id(mediaFile) AS file,
           mediaFile.processing AS processing, mediaFile.lengthSeconds AS lengthSeconds,
           mediaFile.thumbnailPath AS thumbnailPath
         FROM story WHERE mediaFile != NONE
           AND string::starts_with(record::id(mediaFile), '00000000-')
         ORDER BY story`,
      ),
    ).toEqual([
      // Submitted, not processed yet: no facts.
      { story: 'seed_v08', file: '00000000-0000-0000-0000-00000000a008' },
      ...['09', '10', '11'].map((n) => ({
        story: `seed_v${n}`,
        file: `00000000-0000-0000-0000-00000000a0${n}`,
        processing: 'ready',
        lengthSeconds: expect.any(Number),
        thumbnailPath: `00000000-0000-0000-0000-00000000a0${n}/thumbnail.jpg`,
      })),
    ]);
  });

  it('walks each story through the real states: its status log, who added each entry, versions', async () => {
    const migrator = await t.migrator();
    const log = (id: string) =>
      rows<Record<string, unknown>>(
        migrator,
        `SELECT action, status, actor, by, storyVersion, comment, at FROM storyStatusLog
           WHERE story = type::record('story', $id) ORDER BY at`,
        { id },
      );
    // Sent back once, then approved: create, its upload (the pointer to its video) and
    // 4 status entries, each moving the status pointer (moderators decide straight from pending).
    expect(
      await rows(migrator, 'SELECT VALUE version FROM story:seed_v03'),
    ).toEqual([6]);
    expect(
      (await log('seed_v03')).map((e) => [
        e.action,
        e.status,
        e.actor,
        e.storyVersion,
      ]),
    ).toEqual([
      ['sent', 'pending', 'person', 2],
      ['changesRequested', 'editing', 'moderator', 3],
      ['sent', 'pending', 'person', 4],
      ['approved', 'approved', 'moderator', 5],
    ]);
    const sentBack = (await log('seed_w10')).at(-1);
    expect(sentBack).toMatchObject({
      action: 'changesRequested',
      status: 'editing',
      by: 'user:seed_moderator',
    });
    expect(sentBack?.comment).toContain('test feedback');
    // Made-up block list details: each "sent" entry's email and documentation address,
    // and the moderator's email on each of theirs; nothing on the others.
    const who = await rows<Record<string, unknown>>(
      migrator,
      `SELECT action, actor, senderEmail, senderIp, staffEmail, at FROM storyStatusLog
         WHERE story = story:seed_v03 ORDER BY at`,
    );
    for (const e of who) {
      if (e['action'] === 'sent') {
        expect(e['senderEmail']).toMatch(/^[a-z0-9_]+\.test@example\.com$/);
        expect(e['senderIp']).toMatch(/^192\.0\.2\.\d+$/);
        expect(e['staffEmail']).toBeUndefined();
      } else {
        expect(e['staffEmail']).toBe('moderator.test@example.com');
        expect(e['senderEmail']).toBeUndefined();
      }
    }
    expect((await log('seed_v09')).map((e) => e.action)).toEqual(['sent']);
    // Sent, then taken down by its author to edit.
    expect(
      (await log('seed_v11')).map((e) => [e.action, e.status, e.actor]),
    ).toEqual([
      ['sent', 'pending', 'person'],
      ['editStarted', 'editing', 'person'],
    ]);
    expect(await log('seed_w11')).toEqual([]);
    expect(
      await rows(migrator, 'SELECT VALUE currentStatus FROM story:seed_w11'),
    ).toEqual([undefined]);
  });

  it('publishes exactly the approved stories, which api-public-read can read', async () => {
    const reader = await t.service('api_public_read');
    const slugs = await rows<string>(
      reader,
      'SELECT VALUE slug FROM story ORDER BY slug',
    );
    expect(slugs).toEqual(approved.map((s) => s.slug).sort());
    const [skeleton] = await rows<{ title: string; publishedAt: unknown }>(
      reader,
      "SELECT title, currentStatus.publishedAt AS publishedAt FROM story WHERE slug = 'test-story-walking-skeleton'",
    );
    expect(skeleton.title).toBe('Test story: the walking skeleton');
    const [w01] = await rows<{ image: unknown }>(
      reader,
      `SELECT { path: record::id(image.file), width: image.file.width,
         height: image.file.height } AS image FROM story:seed_w01`,
    );
    expect(w01.image).toEqual({
      path: storyPicturePath('seed_w01', 'image-01'),
      width: 1200,
      height: 1600,
    });
  });

  it('every dev database’s latest privacy notice says a browser recording stays on the device until used, and lists upload records and transcription, kept across resets (BR17, TC20, REQ-CON-057, REQ-CON-058)', async () => {
    const reader = await t.service('api_public_read');
    const latest = () =>
      rows<string>(
        reader,
        `SELECT VALUE content FROM ONLY fn::legal::latest('privacyNotice')`,
      );
    // The notice wraps its lines, so compare the words.
    const words = (text: string) => text.replace(/\s+/g, ' ');
    const lines = [
      'If you record in the browser, the recording stays on your device until you choose to use it, then it is uploaded like a file.',
      'How many stories you’ve started, when you submitted stories, and when you uploaded files and of what kind (video, audio or picture), to keep things fair.',
      'The record of when you submitted stories and uploaded files:** 7 days, even if you delete the story. It goes sooner if you delete your account.',
      'turning their speech into transcripts and captions with an AI tool that runs on that computer.',
      'summaries of stories (listed here, with where they run, before we start using them).',
    ];
    const before = words(String(await latest()));
    for (const line of lines) expect(before).toContain(line);
    await reset(seeder, vars());
    expect(words(String(await latest()))).toBe(before);
  });

  it('every fixture person agreed to the latest terms, testimony consent and sharing principles, kept across resets (plan 4e)', async () => {
    const migrator = await t.migrator();
    const agreed = () =>
      rows<Record<string, unknown>>(
        migrator,
        `SELECT id, termsOfUse, termsOfUseAgreedAt, testimonyConsent, testimonyConsentAgreedAt,
           sharingPrinciples, sharingPrinciplesAgreedAt FROM user WHERE string::starts_with(<string> record::id(id), 'seed_') ORDER BY id`,
      );
    const before = await agreed();
    expect(before).toHaveLength(DATASET.people.length + 1);
    for (const person of before) {
      expect(person).toEqual({
        id: expect.any(String),
        termsOfUse: 'termsOfUseAgreement:0',
        termsOfUseAgreedAt: expect.any(String),
        testimonyConsent: 'testimonyConsent:0',
        testimonyConsentAgreedAt: expect.any(String),
        sharingPrinciples: 'sharingPrinciples:0',
        sharingPrinciplesAgreedAt: expect.any(String),
      });
    }
    await reset(seeder, vars());
    expect(await agreed()).toEqual(before);
    // No dummy story is shared beyond the dev site.
    expect(
      await rows(
        migrator,
        'SELECT VALUE id FROM story WHERE socialMediaSharingConsent != NONE',
      ),
    ).toEqual([]);

    // A newer testimony consent: the next reset moves every fixture person to it.
    await run(
      await t.service('api_admin'),
      `CREATE testimonyConsent:1 CONTENT { content: 'Version one', publishedBy: user:legal_admin }`,
    );
    await reset(seeder, vars());
    expect(
      await rows(
        migrator,
        `SELECT VALUE testimonyConsent FROM user
           WHERE string::starts_with(<string> record::id(id), 'seed_')`,
      ),
    ).toEqual(Array(before.length).fill('testimonyConsent:1'));
  });

  it('keeps people who aren’t fixtures, removes their content and stale fixtures (REQ-DEVS-004)', async () => {
    const migrator = await t.migrator();
    await run(
      migrator,
      `CREATE user:someone_real SET clerkUserId = 'user_test_real';
       CREATE user:seed_old SET clerkUserId = 'fixture_seed_old';
       CREATE story:their_draft CONTENT {
         submitter: user:someone_real, slug: 'their-draft', title: 'Theirs',
         body: 'A draft', primaryFormat: 'written'
       };`,
    );
    await reset(seeder, vars());
    expect(
      await rows(migrator, 'SELECT VALUE id FROM user:someone_real'),
    ).toHaveLength(1);
    expect(await rows(migrator, 'SELECT VALUE id FROM user:seed_old')).toEqual(
      [],
    );
    expect(
      await rows(migrator, 'SELECT VALUE id FROM story:their_draft'),
    ).toEqual([]);
  });

  it('marks dev’s Clerk test accounts trusted submitters who agreed to the latest texts, signed in before or not (D112, REQ-DEVS-005)', async () => {
    const migrator = await t.migrator();
    await run(
      migrator,
      `CREATE user:tester_known SET clerkUserId = 'user_tester_known'`,
    );
    const withAccounts = {
      ...vars(),
      testAccounts: ['user_tester_known', 'user_tester_new'],
    };
    await reset(seeder, withAccounts);
    await reset(seeder, withAccounts); // idempotent
    expect(
      await rows(
        migrator,
        `SELECT user.clerkUserId AS clerk, trusted, devSeed FROM submitterLimits
           WHERE user.clerkUserId IN ['user_tester_known', 'user_tester_new'] ORDER BY clerk`,
      ),
    ).toEqual([
      { clerk: 'user_tester_known', trusted: true, devSeed: true },
      { clerk: 'user_tester_new', trusted: true, devSeed: true },
    ]);
    expect(
      await rows(
        migrator,
        `SELECT VALUE id FROM user WHERE clerkUserId = 'user_tester_new'`,
      ),
    ).toHaveLength(1);
    // C1: both are on the latest of each text, so the behavioural suites
    // can share a story straight after a reset.
    expect(
      await rows(
        migrator,
        `SELECT clerkUserId AS clerk,
           termsOfUse = fn::legal::latest('termsOfUseAgreement') AND termsOfUseAgreedAt != NONE AS terms,
           testimonyConsent = fn::legal::latest('testimonyConsent') AND testimonyConsentAgreedAt != NONE AS testimony,
           sharingPrinciples = fn::legal::latest('sharingPrinciples') AND sharingPrinciplesAgreedAt != NONE AS principles
           FROM user WHERE clerkUserId IN ['user_tester_known', 'user_tester_new'] ORDER BY clerk`,
      ),
    ).toEqual([
      {
        clerk: 'user_tester_known',
        terms: true,
        testimony: true,
        principles: true,
      },
      {
        clerk: 'user_tester_new',
        terms: true,
        testimony: true,
        principles: true,
      },
    ]);
  });

  it('puts dev’s staff test accounts on the staff list, agreed to the latest texts, and takes an older test address off it (REQ-DEVS-006)', async () => {
    const migrator = await t.migrator();
    const account = (c: string, role: StaffAccount['role']): StaffAccount => ({
      email: `${c.repeat(40)}+clerk_test@heisreal.today`,
      role,
      clerkUserId: `user_staff_${c}`,
    });
    const withStaff = (...staff: StaffAccount[]) =>
      reset(seeder, buildVars(DATASET, fakeUploads(), { staff }));
    const list = () =>
      rows(migrator, 'SELECT email, role FROM staffMember ORDER BY email');
    await run(
      migrator,
      `CREATE staffMember:\`ann@heisreal.today\`
         SET email = 'ann@heisreal.today', role = 'Admin'`,
    );
    const moderator = account('m', 'Moderator');
    await withStaff(moderator, account('b', 'Admin'));
    await withStaff(moderator, account('c', 'Admin')); // a new address for the Admin
    expect(await list()).toEqual([
      { email: 'ann@heisreal.today', role: 'Admin' },
      { email: account('c', 'Admin').email, role: 'Admin' },
      { email: moderator.email, role: 'Moderator' },
    ]);
    expect(
      await rows(
        migrator,
        `SELECT VALUE termsOfUse = fn::legal::latest('termsOfUseAgreement') FROM user
           WHERE clerkUserId = 'user_staff_m'`,
      ),
    ).toEqual([true]);
    await reset(seeder, vars());
    await run(migrator, 'DELETE staffMember');
  });

  it('leaves the moderation test’s story ready for a moderator to approve at once, with captions on a video of its own', async () => {
    const migrator = await t.migrator();
    await reset(seeder, vars());
    expect(
      await rows(
        migrator,
        `SELECT currentStatus.status AS status, mediaFile.captions.language AS language,
           fn::story::approval_wait($this, time::now()) AS wait,
           fn::story::approval_problem($this) AS problem
         FROM type::record('story', $id)`,
        { id: CAPTIONS_STORY },
      ),
    ).toEqual([{ status: 'pending', language: 'en' }]);
  });

  it('swaps in a set of the private set’s shape, with clips of minutes, and back (REQ-DEVS-007)', async () => {
    const slugs = async () =>
      rows<string>(await t.migrator(), 'SELECT VALUE slug FROM story');
    await reset(seeder, buildVars(nonsense(), nonsenseMedia()));
    expect((await slugs()).sort()).toEqual(
      nonsense()
        .stories.map((s) => s.slug)
        .sort(),
    );
    await reset(seeder, vars());
    expect((await slugs()).sort()).toEqual(
      DATASET.stories.map((s) => s.slug).sort(),
    );
  });

  it('fails on words the database refuses without repeating them', async () => {
    const withTitle = (title: string, slug?: string) => {
      const seed = vars();
      const [first] = seed.stories;
      Object.assign(first.draft, { title, ...(slug && { slug }) });
      return reset(seeder, seed).then(
        () => 'no error',
        (err: Error) => err.message,
      );
    };
    const long = await withTitle(`Zxq plover's "nine" ${'blim '.repeat(40)}`);
    expect(long).toContain('title');
    expect(long).not.toMatch(/zxq|plover|nine|blim/i);
    const [, second] = vars().stories;
    const slug = String(second.draft['slug']);
    const repeated = await withTitle('Zxq plover nine', slug);
    expect(repeated).not.toBe('no error');
    expect(repeated).not.toContain(slug);
  });

  it('remakes dev’s newcomer test accounts, new and agreed to nothing, so housekeeping never erases them (plan 4e, RQ-58)', async () => {
    const migrator = await t.migrator();
    // Agreed already (an earlier test run went through the terms step), and made long
    // ago; the second was erased for real ("Delete my account": its tombstone written and its
    // Clerk deletion still queued, Clerk not reached yet).
    await run(
      migrator,
      `CREATE user:newcomer CONTENT {
         clerkUserId: 'user_newcomer', createdAt: time::now() - 400d,
         termsOfUse: fn::legal::latest('termsOfUseAgreement'), termsOfUseAgreedAt: time::now(),
         testimonyConsent: fn::legal::latest('testimonyConsent'), testimonyConsentAgreedAt: time::now(),
         sharingPrinciples: fn::legal::latest('sharingPrinciples'), sharingPrinciplesAgreedAt: time::now()
       };
       CREATE user:newcomer_two SET clerkUserId = 'user_newcomer_not_signed_in';`,
    );
    await run(await t.service('api_user'), ERASE_ACCOUNT, {
      clerkUserId: 'user_newcomer_not_signed_in',
      reason: 'account_deleted',
    });
    expect(
      await rows(
        migrator,
        `SELECT VALUE ref FROM pendingDeletion WHERE kind = 'clerk_user'`,
      ),
    ).toEqual(['user_newcomer_not_signed_in']);
    expect(await rows(migrator, 'SELECT * FROM erasedIdentity')).toHaveLength(
      1,
    );
    const withNewcomers = {
      ...vars(),
      newcomerAccounts: ['user_newcomer', 'user_newcomer_not_signed_in'],
    };
    await reset(seeder, withNewcomers);
    await reset(seeder, withNewcomers); // idempotent
    expect(
      await rows(
        migrator,
        `SELECT clerkUserId AS clerk, termsOfUse, termsOfUseAgreedAt, testimonyConsent,
           testimonyConsentAgreedAt, sharingPrinciples, sharingPrinciplesAgreedAt, createdAt > time::now() - 1h AS fresh,
           (SELECT VALUE devSeed FROM ONLY type::record('submitterLimits', record::id($parent.id))) AS devSeed
           FROM user
           WHERE clerkUserId IN ['user_newcomer', 'user_newcomer_not_signed_in'] ORDER BY clerk`,
      ),
    ).toEqual([
      { clerk: 'user_newcomer', fresh: true, devSeed: true },
      { clerk: 'user_newcomer_not_signed_in', fresh: true, devSeed: true },
    ]);
    expect(await rows(migrator, 'SELECT * FROM erasedIdentity')).toEqual([]);
    // Nothing left to delete the shared Clerk test users.
    expect(
      await rows(
        migrator,
        `SELECT * FROM pendingDeletion WHERE kind = 'clerk_user'`,
      ),
    ).toEqual([]);
    // Their age can't be backdated after the fact (createdAt is READONLY); libs/database's
    // never-agreed suite shows such a marked account is never erased, however old.
  });

  it('is one transaction: a failure leaves the data as it was', async () => {
    const migrator = await t.migrator();
    const before = await rows(
      migrator,
      'SELECT count() AS n FROM story GROUP ALL',
    );
    const broken = vars();
    broken.stories[broken.stories.length - 1].draft['primaryFormat'] = 'video'; // no media: refused
    broken.stories[broken.stories.length - 1].steps = [
      { action: 'sent', actor: 'person', at: new Date() },
    ];
    await expect(reset(seeder, broken)).rejects.toThrow(
      /needs its video before it is submitted/,
    );
    expect(
      await rows(migrator, 'SELECT count() AS n FROM story GROUP ALL'),
    ).toEqual(before);
  });
});

describe('dev-seed refuses anything but dev', () => {
  it.each([
    ['a database without an environment', { environment: null }, /not dev/],
    ['another environment', { environment: 'prod' }, /not dev/],
  ])('refuses %s and changes nothing', async (_, params, error) => {
    const { t, seeder } = await devDatabase(params);
    try {
      await run(
        await t.migrator(),
        'CREATE theme:keep SET name = "Keep", category = themeCategory:other',
      );
      const result = await outcome(
        seeder,
        RESET_SQL,
        vars() as unknown as Record<string, unknown>,
      );
      expect(result).toEqual({
        ok: false,
        error: expect.stringMatching(error),
      });
      expect(
        await rows(await t.migrator(), 'SELECT VALUE id FROM theme:keep'),
      ).toHaveLength(1);
    } finally {
      await t.close();
    }
  });
});
