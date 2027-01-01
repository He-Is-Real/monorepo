import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  buildWorld,
  createPeople,
  draft,
  edit,
  grantImage,
  processed,
  rows,
  run,
  statusOf,
  submit,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { API_OPTIONS, wideEvents } from '@heisreal/http';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import { RATING_QUEUE, type RatingJob } from '@heisreal/rating-queue';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { MediaUrls } from '@heisreal/story-cards';
import {
  BUNNY_STREAM,
  type BunnyStream,
  signUpload,
} from '@heisreal/story-cards/bunny-stream';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import {
  PICTURE_CHECK_MS,
  STORY_PICTURES,
} from '../src/app/moderation/story-media';
import { STORY_MEDIA_BUDGET_MS } from '@heisreal/story-cards/story-media';

/**
 * Bunny, in memory: records what an Admin's Delete removes at Bunny Stream and in the
 * images zone, fails every call while `down`, as Bunny would in an outage, or never answers
 * while `stalled`.
 */
const NEVER = new Promise<never>(() => undefined);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
class FakeBunny implements BunnyStream {
  down = false;
  stalled = false;
  readonly videos: string[] = [];
  readonly folders: string[] = [];
  /** The thumbnail file Bunny names for each video it has (the approval's check of the recorded picture). */
  readonly pictures = new Map<string, string>();
  readonly looked: string[] = [];
  /** A video's status and fingerprint, where a test changes them from a finished first upload. */
  readonly files = new Map<
    string,
    { status: number; originalHash: string | null }
  >();
  /** A stored picture's fingerprint, where a test changes it; null: the zone has none. */
  readonly stored = new Map<string, string | null>();
  /** Runs once, as Bunny answers about a video. */
  whileLooking: (() => Promise<void>) | null = null;
  async createVideo(): Promise<string> {
    throw new Error('api-admin never creates videos');
  }
  async video(id: string) {
    this.looked.push(id);
    if (this.stalled) return NEVER;
    if (this.down) throw new Error('Bunny Stream get answered 503');
    const hook = this.whileLooking;
    this.whileLooking = null;
    await hook?.();
    const name = this.pictures.get(id);
    return name === undefined
      ? null
      : {
          ...(this.files.get(id) ?? { status: 4, originalHash: sha256(id) }),
          length: 60,
          mp4Height: 1080,
          thumbnailFileName: name,
        };
  }
  async originalBytes(): Promise<number | null> {
    throw new Error('api-admin never asks a file’s size');
  }
  async deleteVideo(id: string) {
    if (this.stalled) return NEVER;
    if (this.down) throw new Error('Bunny Stream delete answered 503');
    this.videos.push(id);
  }
  sign(videoId: string, endsAt: Date) {
    return signUpload('42', 'library-key', videoId, endsAt);
  }
  readonly zone = {
    deleteFolder: async (folder: string) => {
      if (this.stalled) return NEVER;
      if (this.down) throw new Error('The images zone answered 503');
      this.folders.push(folder);
    },
    fingerprint: async (path: string) => {
      if (this.stalled) return NEVER;
      if (this.down) throw new Error('The images zone answered 503');
      const stored = this.stored.get(path);
      return stored === undefined ? sha256(path) : stored;
    },
    link: (path: string) => `https://zone.example/${path}?signed`,
  };
}

const NOTE =
  'Thank you for sharing this. Could you tell us a little more about that winter?';

/**
 * M3 plan PR 6: the moderators' decisions through api-admin's real AppModule on its own login,
 * against the real database rules: approve, send back and reject from pending, hide and show
 * again, overturning a rejection or a take-down, the first decision wins, decisions name what was reviewed, and only an
 * Admin approves anyway, never during the upload-link hour, or deletes. Every answer is checked
 * against api-admin.yaml.
 */
describe('moderation, the decisions (api-admin)', () => {
  const contract = new Contract('api-admin.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: NestExpressApplication;
  let url: string;
  let migrator: Surreal;
  let ann: Surreal;
  let admin: Surreal;
  let n = 0;
  const bunny = new FakeBunny();
  /** The ratings asked of the AI check; while `queueDown`, its queue takes none. */
  const ratings: RatingJob[] = [];
  let queueDown = false;

  // The requests' wide events (as main.ts adds them), kept here instead of stdout.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const entries: Record<string, any>[] = [];
  const sink: LogSink = { write: (_severity, entry) => entries.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  const MOD = { role: 'Moderator', sub: 'user_mod' };
  const ADMIN = { role: 'Admin', sub: 'user_boss' };

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    {
      who = MOD,
      body,
      ifMatch,
    }: {
      who?: { role: string; sub: string };
      body?: unknown;
      ifMatch?: string;
    } = {},
  ) {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${clerk.token(who.sub, { role: who.role })}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(ifMatch !== undefined ? { 'if-match': ifMatch } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    expect(await contract.check(method, res), `${method} ${path}`).toEqual([]);
    const text = await res.text();
    return {
      status: res.status,
      etag: res.headers.get('etag'),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (text ? JSON.parse(text) : undefined) as any,
    };
  }

  /** The review page's view of the story, and the tag its decisions name. */
  const open = async (id: string, who = MOD) => {
    const page = await call('GET', `/v1/moderation/stories/${id}`, { who });
    expect(page.status, id).toBe(200);
    return { story: page.body, tag: `"${page.body.reviewTag}"` };
  };

  const decide = (
    id: string,
    what:
      | 'approve'
      | 'request-changes'
      | 'reject'
      | 'hide'
      | 'show'
      | 'return-to-queue',
    tag: string,
    body?: unknown,
    who = MOD,
  ) =>
    call('POST', `/v1/moderation/stories/${id}/${what}`, {
      who,
      body,
      ifMatch: tag,
    });

  /** Ann's written story, sent for review. */
  const waiting = async () => {
    const id = `dec_${++n}`;
    await draft(ann, id);
    await submit(ann, id);
    return id;
  };

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    ({ ann, admin } = await buildWorld(t));
    await createPeople(t, { boss: 'user_boss' });
    migrator = await t.migrator();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_admin'))
      .overrideProvider(CLERK_CONFIG)
      .useValue(
        parseClerkConfig({
          issuer: clerk.issuer,
          publicKeyPem: clerk.publicKeyPem,
          authorizedParties: clerk.authorizedParty,
        }),
      )
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .overrideProvider(MediaUrls)
      .useValue(new MediaUrls(null))
      .overrideProvider(BUNNY_STREAM)
      .useValue(bunny)
      .overrideProvider(STORY_PICTURES)
      .useValue(bunny.zone)
      // A short wait for Bunny, so the stalled-Bunny case is quick (8 s in the service).
      .overrideProvider(STORY_MEDIA_BUDGET_MS)
      .useValue(300)
      .overrideProvider(PICTURE_CHECK_MS)
      .useValue(300)
      .overrideProvider(RATING_QUEUE)
      .useValue({
        mode: 'all',
        publish: async (job: RatingJob) => {
          if (queueDown) throw new Error('Pub/Sub answered 503');
          ratings.push(job);
        },
      })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      ...API_OPTIONS,
      logger: false,
    });
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    app.use(wideEvents('api-admin')); // as main.ts
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    await app?.close();
    await t?.close();
  });

  it('approve publishes it, named as the moderator; the page then offers to hide it', async () => {
    const id = await waiting();
    const { story, tag } = await open(id);
    expect(story.status).toBe('pending');
    const approved = await decide(id, 'approve', tag);
    expect(approved.status).toBe(200);
    expect(approved.body).toEqual({ id, version: expect.any(Number) });
    expect(await statusOf(migrator, id)).toBe('approved');
    expect(
      await rows(
        migrator,
        `SELECT VALUE [actor, record::id(by)] FROM storyStatusLog
           WHERE story = type::record('story', $id) AND action = 'approved'`,
        { id },
      ),
    ).toEqual([['moderator', 'moderator']]); // user_mod's own user record
    // Published stories open too, with the approval in their history.
    const after = await open(id);
    expect(after.story.status).toBe('approved');
    expect(
      after.story.statusLog.map((e: { action: string }) => e.action),
    ).toEqual(['sent', 'approved']);
    // The answer's ETag is what the next decision names.
    expect(approved.etag).toBe(after.tag);
  });

  it('opening, deciding on and deleting a story log its title in plain beside its id (LGG-3)', async () => {
    const id = await waiting();
    const title = `Story ${id}`;
    /** The request event for `route` about this story, once written (after the answer). */
    const eventFor = async (method: string, route: string) => {
      const find = () =>
        entries.find(
          (e) =>
            e['event'] === 'request' &&
            e['http']?.method === method &&
            e['http']?.route === route &&
            e['story']?.id === id,
        );
      await vi.waitFor(() => expect(find()).toBeDefined());
      return find() ?? {};
    };
    const { tag } = await open(id);
    expect((await decide(id, 'approve', tag)).status).toBe(200);
    const hidden = await decide(id, 'hide', (await open(id)).tag, {
      reason: NOTE,
    });
    expect(hidden.status).toBe(200);
    expect(
      (await call('DELETE', `/v1/moderation/stories/${id}`, { who: ADMIN }))
        .status,
    ).toBe(204);
    for (const [method, route] of [
      ['GET', '/v1/moderation/stories/:id'],
      ['POST', '/v1/moderation/stories/:id/approve'],
      ['POST', '/v1/moderation/stories/:id/hide'],
      ['DELETE', '/v1/moderation/stories/:id'],
    ] as const) {
      const event = await eventFor(method, route);
      expect([route, event['story']]).toEqual([
        route,
        expect.objectContaining({ id, title }),
      ]);
      // Never hashed: no title fingerprint anywhere on the event.
      expect(JSON.stringify(event)).not.toMatch(/title_hash/);
    }
    // The hide's note is request content: a fingerprint on success, the title beside it plain.
    const hide = await eventFor('POST', '/v1/moderation/stories/:id/hide');
    expect(hide['request']).toEqual({
      body_hash: expect.stringMatching(/^hk1:/),
      body_length: expect.any(Number),
    });
  });

  it('send back and reject need a note of 1–2000 characters, which the person reads (REQ-MOD-056)', async () => {
    const back = await waiting();
    const { tag } = await open(back);
    for (const body of [
      undefined,
      {},
      { feedbackToSubmitter: '   ' },
      { feedbackToSubmitter: 'x'.repeat(2001) },
    ]) {
      const refused = await decide(back, 'request-changes', tag, body);
      expect([refused.status, refused.body.code]).toEqual([
        400,
        'validation_failed',
      ]);
      expect(refused.body.errors[0].pointer).toBe('/feedbackToSubmitter');
    }
    expect(await statusOf(migrator, back)).toBe('pending');
    expect(
      (
        await decide(back, 'request-changes', tag, {
          feedbackToSubmitter: `  ${NOTE}  `,
        })
      ).status,
    ).toBe(200);
    expect(await statusOf(migrator, back)).toBe('editing');
    // The person reads the note, trimmed; moderators still open it, with nothing to decide.
    expect(
      await rows(
        ann,
        `SELECT VALUE currentStatus.comment FROM type::record('story', $id)`,
        { id: back },
      ),
    ).toEqual([NOTE]);
    const sentBack = await call('GET', `/v1/moderation/stories/${back}`);
    expect([sentBack.status, sentBack.body.status]).toEqual([200, 'editing']);

    const no = await waiting();
    const opened = await open(no);
    expect(
      (
        await decide(no, 'reject', opened.tag, {
          feedbackToSubmitter: 'x'.repeat(2000),
        })
      ).status,
    ).toBe(200);
    expect(await statusOf(migrator, no)).toBe('rejected');
  });

  it('the first decision wins (D-1): the second moderator is told another has decided (REQ-MOD-062)', async () => {
    const id = await waiting();
    const { tag } = await open(id);
    const other = { role: 'Moderator', sub: 'user_boss' };
    const [a, b] = await Promise.all([
      decide(id, 'approve', tag),
      decide(id, 'reject', tag, { feedbackToSubmitter: NOTE }, other),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)?.body.code).toBe(
      'already_decided',
    );
    // One decision only.
    expect(
      await rows(
        migrator,
        `SELECT VALUE action FROM storyStatusLog WHERE story = type::record('story', $id)
           AND actor = 'moderator'`,
        { id },
      ),
    ).toHaveLength(1);
    // Later, the losing moderator's page still open: the same.
    const lost = a.status === 409 ? MOD : other;
    expect((await decide(id, 'approve', tag, undefined, lost)).body.code).toBe(
      'already_decided',
    );
  });

  it('a moderator’s own decision sent again with the old review tag, the same or another, is refused as the story having changed, nothing written; never "another moderator" (REQ-MOD-062, REQ-MOD-063)', async () => {
    const id = await waiting();
    const { tag } = await open(id);
    const note = { feedbackToSubmitter: NOTE };
    const first = await decide(id, 'request-changes', tag, note);
    expect(first.status).toBe(200);
    const entries = () =>
      rows(
        migrator,
        `SELECT VALUE action FROM storyStatusLog WHERE story = type::record('story', $id)
           AND actor = 'moderator'`,
        { id },
      );
    expect(await entries()).toHaveLength(1);
    // The same decision sent again (a retry after a lost answer), another note, another
    // action: each names a review the story has moved on from (the contract: 412 unless
    // another moderator decided).
    for (const [what, body] of [
      ['request-changes', note],
      ['request-changes', { feedbackToSubmitter: `${NOTE} more` }],
      ['reject', note],
    ] as const) {
      const again = await decide(id, what, tag, body);
      expect([again.status, again.body.code], what).toEqual([
        412,
        'stale_version',
      ]);
    }
    expect(await entries()).toHaveLength(1);
  });

  it('decisions name what was reviewed (G14): a story that changed since is refused, a forged or missing tag too (REQ-SAV-001, REQ-MOD-063)', async () => {
    const id = await waiting();
    const { tag } = await open(id);
    // Background work changing the version alone changes nothing reviewed.
    await run(migrator, `UPDATE type::record('story', $id) SET version += 1`, {
      id,
    });
    const same = await open(id);
    expect(same.tag).toBe(tag);
    // The person takes it down to edit and sends it again: a new entry.
    await edit(ann, id);
    await submit(ann, id);
    const stale = await decide(id, 'approve', tag);
    expect([stale.status, stale.body.code]).toEqual([412, 'stale_version']);
    expect((await decide(id, 'approve', '"forged"')).status).toBe(412);
    const missing = await call('POST', `/v1/moderation/stories/${id}/approve`);
    expect([missing.status, missing.body.code]).toEqual([
      428,
      'if_match_required',
    ]);
    expect(await statusOf(migrator, id)).toBe('pending');
    // A story that's gone.
    expect((await decide('no_such_story', 'approve', tag)).status).toBe(404);
  });

  it('hide needs a reason and takes the story down until a moderator shows it again (G5) (REQ-MOD-014, REQ-MOD-015, REQ-MOD-057)', async () => {
    const id = await waiting();
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    const live = await open(id);
    const refused = await decide(id, 'hide', live.tag, { reason: '' });
    expect([refused.status, refused.body.errors[0].pointer]).toEqual([
      400,
      '/reason',
    ]);
    // Nothing else from approved: approving again is refused.
    expect((await decide(id, 'approve', live.tag)).body.code).toBe(
      'wrong_status',
    );
    expect(
      (
        await decide(id, 'hide', live.tag, {
          reason: 'A third party is named; checking with them first.',
        })
      ).status,
    ).toBe(200);
    expect(await statusOf(migrator, id)).toBe('hidden');
    expect(
      await rows(
        await t.service('api_public_read'),
        `SELECT id FROM type::record('story', $id)`,
        { id },
      ),
    ).toEqual([]);
    const hidden = await open(id);
    expect(hidden.story.status).toBe('hidden');
    expect((await decide(id, 'show', hidden.tag, {}, ADMIN)).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
    // Joel 2026-11-17: the history names the staff member who took each action, by
    // email, to Moderators and Admins alike; the person's own entries name nobody.
    for (const who of [MOD, ADMIN]) {
      expect(
        (await open(id, who)).story.statusLog.map(
          (e: { action: string; staffEmail: string | null }) => [
            e.action,
            e.staffEmail,
          ],
        ),
      ).toEqual([
        ['sent', null],
        ['approved', 'mod@heisreal.today'],
        ['hiddenByModerator', 'mod@heisreal.today'],
        ['shownByModerator', 'boss@heisreal.today'],
      ]);
    }
  });

  it('approve anyway is for Admins and skips the upload cooldown too, while the link is still live; a Moderator waits until the time given (G11, G24, MA4 D, REQ-SAV-005, REQ-MOD-088, REQ-MOD-091)', async () => {
    const id = `dec_${++n}`;
    await draft(ann, id);
    // A picture uploaded just now: its link is live for 10 minutes, and the picture may still be
    // arriving for 4 h 30 min after that.
    const [version] = await rows<number>(
      migrator,
      `SELECT VALUE version FROM type::record('story', $id)`,
      { id },
    );
    const pic = await grantImage(await t.service('api_user'), {
      story: id,
      person: 'ann',
      version,
    });
    expect(pic).toMatchObject({ ok: true });
    await submit(ann, id);
    await processed(await t.service('workflow'), id);
    const { tag } = await open(id);

    const waits = await decide(id, 'approve', tag);
    expect(waits.status).toBe(409);
    expect(waits.body.code).toBe('media_recently_uploaded');
    const until = Date.parse(waits.body.availableAt);
    // 280 minutes, give or take 3: longer than a clock jump (libs/auth/src/testing.ts).
    expect(until).toBeGreaterThan(Date.now() + 277 * 60_000);
    expect(until).toBeLessThan(Date.now() + 283 * 60_000);

    // A Moderator may not ask to skip it.
    const moderator = await decide(id, 'approve', tag, { approveAnyway: true });
    expect([moderator.status, moderator.body.code]).toEqual([
      403,
      'role_required',
    ]);
    expect(await statusOf(migrator, id)).toBe('pending');

    // An Admin may, and the approval records the skipped wait.
    const anyway = await decide(
      id,
      'approve',
      tag,
      { approveAnyway: true },
      ADMIN,
    );
    expect(anyway.status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
    expect(
      await rows(
        admin,
        `SELECT VALUE currentStatus.skippedMediaWait FROM type::record('story', $id)`,
        { id },
      ),
    ).toEqual([true]);
  });

  it('an Admin’s approve anyway while the link is live still gets the checks at Bunny (SB43, MA4 D, REQ-MOD-091, REQ-MOD-096)', async () => {
    const { id, video } = await sentVideo('thumbnail_1a2b3c4d.jpg', '5m');
    await processed(await t.service('workflow'), id);
    const { tag } = await open(id);
    // Bunny shows another picture than the recorded one.
    bunny.pictures.set(video, 'thumbnail_99999999.jpg');
    const refused = await decide(
      id,
      'approve',
      tag,
      { approveAnyway: true },
      ADMIN,
    );
    expect([refused.status, refused.body.code]).toEqual([
      409,
      'picture_changed_at_bunny',
    ]);
    expect(await statusOf(migrator, id)).toBe('pending');
    bunny.pictures.set(video, 'thumbnail_1a2b3c4d.jpg');
    expect(
      (await decide(id, 'approve', tag, { approveAnyway: true }, ADMIN)).status,
    ).toBe(200);
  });

  /**
   * Ann's video story, sent, its file uploaded a day ago, with the thumbnail file
   * recorded and Bunny showing that file. Answers the story and video ids.
   */
  const sentVideo = async (
    recorded: string | null = 'thumbnail_1a2b3c4d.jpg',
    /** How long ago its upload link was given out (a SurrealQL duration). */
    ago = '1d',
  ) => {
    const id = `dec_${++n}`;
    const video = randomUUID();
    await draft(ann, id, { primaryFormat: 'video', body: undefined });
    await run(
      migrator,
      `CREATE type::record('storyFile', $video) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'video',
         contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1,
         at: time::now() - <duration> $ago,
         thumbnailPath: IF $recorded != NONE { $video + '/' + $recorded } };
       UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $video);`,
      { id, video, recorded: recorded ?? undefined, ago },
    );
    if (recorded) bunny.pictures.set(video, recorded);
    await submit(ann, id);
    return { id, video };
  };

  /** The same, its file processed: approvable. */
  async function sentVideoReady() {
    const sent = await sentVideo();
    await processed(await t.service('workflow'), sent.id);
    return sent;
  }

  it('a story whose media is still being processed: a Moderator waits, an Admin approves anyway and the entry says so (REQ-SAV-005, REQ-MOD-090, REQ-MOD-091)', async () => {
    const { id, video } = await sentVideo();
    await processed(await t.service('workflow'), id);
    // A check of the video still open, as api-user opens one.
    await run(
      await t.service('api_user'),
      `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'submitted')`,
      { video },
    );
    const { tag } = await open(id);
    const waits = await decide(id, 'approve', tag);
    expect([waits.status, waits.body.code]).toEqual([
      409,
      'media_still_processing',
    ]);
    expect(
      (await decide(id, 'approve', tag, { approveAnyway: true }, ADMIN)).status,
    ).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
    expect(
      await rows(
        admin,
        `SELECT VALUE currentStatus.skippedMediaWait FROM type::record('story', $id)`,
        { id },
      ),
    ).toEqual([true]);
  });

  it.each(['transcript_not_ready', 'transcript_unavailable'])(
    'a video with no transcript: a Moderator is refused with %s, an Admin approves or shows it anyway and the entry says so (REQ-TRN-015, REQ-TRN-025, REQ-MOD-091, REQ-MOD-093)',
    async (code) => {
      const { id, video } = await sentVideo();
      await processed(await t.service('workflow'), id, { transcribed: false });
      if (code === 'transcript_not_ready') {
        await run(
          await t.service('workflow'),
          `RETURN fn::media::queue_job(type::record('storyFile', $video), 'transcribe', 'submitted')`,
          { video },
        );
      }
      const skipped = () =>
        rows(
          admin,
          `SELECT VALUE currentStatus.skippedMediaWait FROM type::record('story', $id)`,
          { id },
        );
      for (const [what, before] of [
        ['approve', 'pending'],
        ['show', 'hidden'],
      ] as const) {
        const { tag } = await open(id);
        const refused = await decide(id, what, tag);
        expect([refused.status, refused.body.code]).toEqual([409, code]);
        expect(await statusOf(migrator, id)).toBe(before);
        const asked = await decide(id, what, tag, { approveAnyway: true });
        expect([asked.status, asked.body.code]).toEqual([403, 'role_required']);
        expect(
          (await decide(id, what, tag, { approveAnyway: true }, ADMIN)).status,
        ).toBe(200);
        expect(await skipped()).toEqual([true]);
        if (what === 'approve') {
          const hidden = await decide(id, 'hide', (await open(id)).tag, {
            reason: NOTE,
          });
          expect(hidden.status).toBe(200);
        }
      }
    },
  );

  // Joel, 2026-11-17: a picture can reach Bunny late (a send that timed out, another
  // tab), so approval compares Bunny's thumbnail file with the recorded one.
  it('a video story is approved only while Bunny shows the recorded picture; approve anyway too (REQ-SAV-005, REQ-MOD-094, REQ-MOD-096, REQ-MOD-097, REQ-ERR-051)', async () => {
    const PICTURE_CHANGED = {
      code: 'picture_changed_at_bunny',
      detail:
        'The picture changed at Bunny. Send it back so the person sends again.',
    };
    // Bunny shows another file: refused, for a Moderator and an Admin approving anyway alike.
    const late = await sentVideo();
    await processed(await t.service('workflow'), late.id);
    bunny.pictures.set(late.video, 'thumbnail_0badf00d.jpg');
    const lateTag = (await open(late.id)).tag;
    const refused = await decide(late.id, 'approve', lateTag);
    expect([refused.status, refused.body]).toEqual([
      409,
      expect.objectContaining(PICTURE_CHANGED),
    ]);
    const anyway = await decide(
      late.id,
      'approve',
      lateTag,
      { approveAnyway: true },
      ADMIN,
    );
    expect([anyway.status, anyway.body]).toEqual([
      409,
      expect.objectContaining(PICTURE_CHANGED),
    ]);
    expect(await statusOf(migrator, late.id)).toBe('pending');
    // Sending it back still works, so the person sends again.
    expect(
      (
        await decide(late.id, 'request-changes', lateTag, {
          feedbackToSubmitter: NOTE,
        })
      ).status,
    ).toBe(200);

    // Nothing recorded: refused the same way.
    const none = await sentVideo(null);
    await processed(await t.service('workflow'), none.id);
    bunny.pictures.set(none.video, 'thumbnail.jpg');
    const noneRefused = await decide(
      none.id,
      'approve',
      (await open(none.id)).tag,
    );
    expect([noneRefused.status, noneRefused.body.code]).toEqual([
      409,
      'picture_changed_at_bunny',
    ]);
    expect(await statusOf(migrator, none.id)).toBe('pending');

    // Bunny down, stalled or without the video: never approved unchecked; staff are told why.
    const WHY = {
      down: 'Bunny Stream get answered 503',
      stalled: 'no answer within 300 ms',
      gone: 'Bunny has no such video',
    };
    const ok = await sentVideo();
    await processed(await t.service('workflow'), ok.id);
    const { tag } = await open(ok.id);
    for (const how of ['down', 'stalled', 'gone'] as const) {
      bunny.down = how === 'down';
      bunny.stalled = how === 'stalled';
      if (how === 'gone') bunny.pictures.delete(ok.video);
      const failed = await decide(ok.id, 'approve', tag);
      expect([failed.status, failed.body], how).toEqual([
        502,
        {
          type: 'about:blank',
          title: 'Bad gateway',
          status: 502,
          code: 'bunny_unavailable',
          detail: 'The video couldn’t be checked.',
          cause: WHY[how],
        },
      ]);
      expect(await statusOf(migrator, ok.id), how).toBe('pending');
    }
    bunny.down = false;
    bunny.stalled = false;
    bunny.pictures.set(ok.video, 'thumbnail_1a2b3c4d.jpg');

    // Bunny shows the recorded file: approved.
    expect((await decide(ok.id, 'approve', tag)).status).toBe(200);
    expect(await statusOf(migrator, ok.id)).toBe('approved');
    expect(bunny.looked).toContain(ok.video);
  });

  // Joel, 2026-11-17: Show again puts a story back on the site, so it gets approval's
  // picture check at Bunny too.
  it('Show again shows a hidden video story only while Bunny shows the recorded picture (REQ-SAV-005, REQ-MOD-094, REQ-MOD-096, REQ-MOD-097, REQ-ERR-051)', async () => {
    const { id, video } = await sentVideo();
    await processed(await t.service('workflow'), id);
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    expect(
      (await decide(id, 'hide', (await open(id)).tag, { reason: NOTE })).status,
    ).toBe(200);
    const { tag } = await open(id);

    // Bunny shows another file: stays hidden, for a Moderator and an Admin showing anyway alike.
    bunny.pictures.set(video, 'thumbnail_0badf00d.jpg');
    for (const [body, who] of [
      [undefined, undefined],
      [{ approveAnyway: true }, ADMIN],
    ] as const) {
      const refused = await decide(id, 'show', tag, body, who);
      expect([refused.status, refused.body]).toEqual([
        409,
        expect.objectContaining({
          code: 'picture_changed_at_bunny',
          detail:
            'The picture changed at Bunny. Send it back so the person sends again.',
        }),
      ]);
      expect(await statusOf(migrator, id)).toBe('hidden');
    }

    // Bunny down: the generic answer, still hidden.
    bunny.pictures.set(video, 'thumbnail_1a2b3c4d.jpg');
    bunny.down = true;
    const failed = await decide(id, 'show', tag);
    bunny.down = false;
    expect([failed.status, failed.body.code]).toEqual([
      502,
      'bunny_unavailable',
    ]);
    expect(await statusOf(migrator, id)).toBe('hidden');

    // Bunny shows the recorded file: back on the site.
    expect((await decide(id, 'show', tag)).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
  });

  /** Approve and Approve anyway on a waiting story, Show again and Show anyway on a hidden one. */
  const publishing = async (id: string, tag: string) => {
    const what =
      (await statusOf(migrator, id)) === 'hidden' ? 'show' : 'approve';
    return [
      await decide(id, what, tag),
      await decide(id, what, tag, { approveAnyway: true }, ADMIN),
    ].map((r) => [r.status, r.body.code ?? null]);
  };
  const CHANGED = [412, 'stale_version'];
  const hide = async (id: string) =>
    expect(
      (await decide(id, 'hide', (await open(id)).tag, { reason: NOTE })).status,
    ).toBe(200);

  /**
   * Ann's written story with a picture whose upload link has ended, sent for review.
   */
  const sentPicture = async () => {
    const id = `dec_${++n}`;
    const path = `stories/${id}/${'a'.repeat(32)}.webp`;
    await draft(ann, id);
    await run(
      migrator,
      `CREATE type::record('storyFile', $path) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'image',
         contentType: 'image/webp', sizeBytes: 1000, width: 900, height: 1200, storyVersion: 1,
         at: time::now() - 1d };
       UPDATE type::record('story', $id) SET image = { file: type::record('storyFile', $path) };`,
      { id, path },
    );
    await submit(ann, id);
    await processed(await t.service('workflow'), id);
    return { id, path };
  };

  /** Ann's audio story, sent: what it shows is the picture video the result writer made of it. */
  const sentAudio = async () => {
    const id = `dec_${++n}`;
    const audio = randomUUID();
    const video = randomUUID();
    await draft(ann, id, { primaryFormat: 'audio', body: undefined });
    await run(
      migrator,
      `CREATE type::record('storyFile', $audio) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'audio',
         contentType: 'audio/mp4', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d,
         detachedAt: time::now() };
       CREATE type::record('storyFile', $video) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'audio',
         contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d,
         renderOf: type::record('storyFile', $audio) };
       UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $video);`,
      { id, audio, video },
    );
    bunny.pictures.set(video, 'thumbnail_0a1b2c3d.jpg');
    await submit(ann, id);
    await processed(await t.service('workflow'), id);
    return { id, video };
  };

  it.each([
    ['video', sentVideoReady],
    ['audio', sentAudio],
  ] as const)(
    '%s: a file replaced after it was reviewed is never approved or shown again, anyway or not, until a moderator opens the new one (REQ-MOD-063, REQ-MOD-158)',
    async (_format, sent) => {
      const { id, video } = await sent();
      const first = await open(id);
      bunny.files.set(video, { status: 4, originalHash: sha256('second') });
      expect(await publishing(id, first.tag)).toEqual([CHANGED, CHANGED]);
      expect(await statusOf(migrator, id)).toBe('pending');
      // Opened again, the page shows the new file, so it can be approved.
      expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
        200,
      );

      await hide(id);
      const hidden = await open(id);
      bunny.files.set(video, { status: 4, originalHash: sha256('third') });
      expect(await publishing(id, hidden.tag)).toEqual([CHANGED, CHANGED]);
      expect(await statusOf(migrator, id)).toBe('hidden');
      expect((await decide(id, 'show', (await open(id)).tag)).status).toBe(200);
    },
  );

  it('a picture replaced after it was reviewed is never approved or shown again, anyway or not, until a moderator opens the new one, which the page shows as it is stored (REQ-MOD-158)', async () => {
    const { id, path } = await sentPicture();
    const first = await open(id);
    // Read from the zone itself: the delivery network may still hold the picture it replaced.
    expect(first.story.image.url).toBe(`https://zone.example/${path}?signed`);
    bunny.stored.set(path, sha256('second'));
    expect(await publishing(id, first.tag)).toEqual([CHANGED, CHANGED]);
    expect(await statusOf(migrator, id)).toBe('pending');
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    await hide(id);
    const hidden = await open(id);
    bunny.stored.set(path, sha256('third'));
    expect(await publishing(id, hidden.tag)).toEqual([CHANGED, CHANGED]);
    expect(await statusOf(migrator, id)).toBe('hidden');
  });

  it('a file still being processed again at the video host, or without a fingerprint, is never approved (REQ-MOD-158, REQ-MOD-159)', async () => {
    const { id, video } = await sentVideoReady();
    const { tag } = await open(id);
    // The host names the old fingerprint for a while after a new file arrives.
    bunny.files.set(video, { status: 2, originalHash: sha256(video) });
    expect(await publishing(id, tag)).toEqual([CHANGED, CHANGED]);
    // Opened while it is processed: the page names no file, so nothing approves from it.
    const during = await open(id);
    bunny.files.delete(video);
    expect(await publishing(id, during.tag)).toEqual([CHANGED, CHANGED]);
    bunny.files.set(video, { status: 4, originalHash: null });
    expect(await publishing(id, tag)).toEqual([CHANGED, CHANGED]);
    expect(await publishing(id, (await open(id)).tag)).toEqual([
      CHANGED,
      CHANGED,
    ]);
    expect(await statusOf(migrator, id)).toBe('pending');

    const picture = await sentPicture();
    bunny.stored.set(picture.path, null);
    expect(await publishing(picture.id, (await open(picture.id)).tag)).toEqual([
      CHANGED,
      CHANGED,
    ]);
    expect(await statusOf(migrator, picture.id)).toBe('pending');
  });

  it('the review page opens while the video host is down or stalled; approval then waits for the host, and for the page to be opened again (REQ-MOD-097, REQ-MOD-159)', async () => {
    for (const sent of [sentVideoReady, sentPicture]) {
      for (const how of ['down', 'stalled'] as const) {
        const { id } = await sent();
        const { tag: whole } = await open(id);
        bunny[how] = true;
        const { tag } = await open(id);
        const waits = await publishing(id, whole);
        bunny[how] = false;
        const unavailable = [502, 'bunny_unavailable'];
        expect(waits, how).toEqual([unavailable, unavailable]);
        expect(await publishing(id, tag), how).toEqual([CHANGED, CHANGED]);
        expect(await statusOf(migrator, id), how).toBe('pending');
        expect((await decide(id, 'approve', whole)).status, how).toBe(200);
      }
    }
  });

  it('send back, reject and take down never ask about the files (REQ-MOD-158)', async () => {
    const { id, video } = await sentVideoReady();
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    const { tag } = await open(id);
    bunny.files.set(video, { status: 4, originalHash: sha256('second') });
    const hidden = await decide(id, 'hide', tag, { reason: NOTE });
    expect(hidden.status).toBe(200);
    expect(
      (
        await decide(id, 'reject', hidden.etag as string, {
          feedbackToSubmitter: NOTE,
        })
      ).status,
    ).toBe(200);
  });

  it('an upload link that ends while the video host is being asked still refuses the approval (REQ-MOD-088)', async () => {
    const { id, video } = await sentVideoReady();
    const { tag } = await open(id);
    // The video's upload link ends just now: after the decision began, before it is written.
    bunny.whileLooking = async () => {
      await run(
        migrator,
        `LET $f = type::record('storyFile', $video);
         LET $row = (SELECT * FROM ONLY $f);
         DELETE $f RETURN NONE;
         CREATE $f CONTENT object::extend($row, { reviewableFrom: time::now() }) RETURN NONE;`,
        { video },
      );
    };
    const refused = await decide(id, 'approve', tag);
    expect([refused.status, refused.body.code]).toEqual([
      409,
      'media_recently_uploaded',
    ]);
    expect(await statusOf(migrator, id)).toBe('pending');
    expect((await decide(id, 'approve', tag)).status).toBe(200);
  });

  /** The story's status log, as api-admin's review page lists it. */
  const actions = async (id: string) =>
    (await open(id)).story.statusLog.map((e: { action: string }) => e.action);
  /** When the nightly housekeeping would delete it, or null: the database's one rule. */
  const deletesAt = async (id: string) =>
    (
      await rows<string | null>(
        migrator,
        `SELECT VALUE fn::story::deletes_at(id) FROM type::record('story', $id)`,
        { id },
      )
    )[0] ?? null;
  /** The site takes it off itself: its video or audio can't play. */
  const hideBySite = (id: string) =>
    run(
      migrator,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $id), action: 'hiddenBySystem',
         actor: 'system', hiddenReason: 'media_unavailable' }`,
      { id },
    );
  const rejectNow = async (id: string) =>
    expect(
      (
        await decide(id, 'reject', (await open(id)).tag, {
          feedbackToSubmitter: NOTE,
        })
      ).status,
    ).toBe(200);

  it('every taken-down story, whoever took it down, can be rejected or sent back with a note (OV-2) (REQ-MOD-068)', async () => {
    // Taken down by a moderator, then rejected (refused before a take-down could be overturned).
    const hidByMod = await waiting();
    expect(
      (await decide(hidByMod, 'approve', (await open(hidByMod)).tag)).status,
    ).toBe(200);
    expect(
      (
        await decide(hidByMod, 'hide', (await open(hidByMod)).tag, {
          reason: NOTE,
        })
      ).status,
    ).toBe(200);
    await rejectNow(hidByMod);
    expect(await statusOf(migrator, hidByMod)).toBe('rejected');

    // Taken down by the site, then rejected or sent back.
    for (const what of ['reject', 'request-changes'] as const) {
      const hidBySite = await waiting();
      expect(
        (await decide(hidBySite, 'approve', (await open(hidBySite)).tag))
          .status,
      ).toBe(200);
      await hideBySite(hidBySite);
      const site = await open(hidBySite);
      expect(site.story.status).toBe('hidden');
      // A note is needed, as from pending.
      expect((await decide(hidBySite, what, site.tag, {})).status).toBe(400);
      expect(
        (await decide(hidBySite, what, site.tag, { feedbackToSubmitter: NOTE }))
          .status,
      ).toBe(200);
      expect(await statusOf(migrator, hidBySite)).toBe(
        what === 'reject' ? 'rejected' : 'editing',
      );
    }

    // Taken down by a moderator, then sent back: the person reads the note and can change it.
    const back = await waiting();
    expect((await decide(back, 'approve', (await open(back)).tag)).status).toBe(
      200,
    );
    expect(
      (await decide(back, 'hide', (await open(back)).tag, { reason: NOTE }))
        .status,
    ).toBe(200);
    const taken = await open(back);
    // Nothing else from hidden: no second take-down, no approval, no return to the queue.
    for (const what of ['hide', 'approve', 'return-to-queue'] as const) {
      const refused = await decide(back, what, taken.tag, { reason: NOTE });
      expect([refused.status, refused.body.code], what).toEqual([
        409,
        'wrong_status',
      ]);
    }
    expect(
      (
        await decide(back, 'request-changes', taken.tag, {
          feedbackToSubmitter: 'Please leave out the surname.',
        })
      ).status,
    ).toBe(200);
    expect(await statusOf(migrator, back)).toBe('editing');
    expect(
      await rows(
        ann,
        `SELECT VALUE currentStatus.comment FROM type::record('story', $id)`,
        { id: back },
      ),
    ).toEqual(['Please leave out the surname.']);
  });

  it('a rejected story can be approved again; one published before keeps its first publication date (OV-1, OV-5) (REQ-MOD-071, REQ-MOD-076)', async () => {
    // Rejected while waiting: never published, so it is published now.
    const fresh = await waiting();
    await rejectNow(fresh);
    expect(await deletesAt(fresh)).not.toBeNull();
    const rejected = await open(fresh);
    expect(rejected.story.status).toBe('rejected');
    const approved = await decide(fresh, 'approve', rejected.tag, {}, ADMIN);
    expect(approved.status).toBe(200);
    expect(await statusOf(migrator, fresh)).toBe('approved');
    // The rejection's 90-day deletion no longer applies.
    expect(await deletesAt(fresh)).toBeNull();

    // Published, taken down by the site, rejected, then approved again: its first date stands.
    const id = await waiting();
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    const published = async () =>
      rows<string>(
        await t.service('api_public_read'),
        `SELECT VALUE currentStatus.publishedAt FROM type::record('story', $id)`,
        { id },
      );
    const [first] = await published();
    expect(first).toBeDefined();
    await hideBySite(id);
    await rejectNow(id);
    expect(await published()).toEqual([]);
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    expect(await published()).toEqual([first]);
    expect(await actions(id)).toEqual([
      'sent',
      'approved',
      'hiddenBySystem',
      'rejected',
      'approved',
    ]);
  });

  it('approving a rejected story runs approval’s checks: the upload cooldown holds unless an Admin approves anyway (REQ-MOD-073, REQ-MOD-091)', async () => {
    const id = `dec_${++n}`;
    await draft(ann, id);
    // A picture uploaded just now: it could still be replaced for 4 h 40 min.
    const pic = await grantImage(await t.service('api_user'), {
      story: id,
      person: 'ann',
      version: await versionOf(id),
    });
    expect(pic).toMatchObject({ ok: true });
    await submit(ann, id);
    await processed(await t.service('workflow'), id);
    await rejectNow(id);
    const { tag } = await open(id);
    const refused = await decide(id, 'approve', tag, {}, ADMIN);
    expect([refused.status, refused.body.code]).toEqual([
      409,
      'media_recently_uploaded',
    ]);
    expect(await statusOf(migrator, id)).toBe('rejected');
    expect(
      (await decide(id, 'approve', tag, { approveAnyway: true }, ADMIN)).status,
    ).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
  });

  it('a rejected story can be sent back with a note, or put back in the waiting list unchanged (OV-1, OV-3) (REQ-MOD-071, REQ-MOD-072, REQ-MOD-148)', async () => {
    const id = await waiting();
    await rejectNow(id);
    const rejected = await open(id);
    // Nothing else from rejected: no take-down, no show again, no second rejection.
    for (const what of ['hide', 'show', 'reject'] as const) {
      const refused = await decide(id, what, rejected.tag, {
        reason: NOTE,
        feedbackToSubmitter: NOTE,
      });
      expect([refused.status, refused.body.code], what).toEqual([
        409,
        'wrong_status',
      ]);
    }
    // Back in the waiting list: no note, its words and files as they were.
    const back = await decide(id, 'return-to-queue', rejected.tag);
    expect(back.status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('pending');
    expect(await deletesAt(id)).toBeNull();
    const waitingAgain = await open(id);
    expect(back.etag).toBe(waitingAgain.tag);
    for (const field of ['title', 'body', 'themes', 'media'])
      expect(waitingAgain.story[field], field).toEqual(rejected.story[field]);
    expect(waitingAgain.story).not.toHaveProperty('description');
    expect(
      waitingAgain.story.statusLog.map(
        (e: { action: string; status: string; comment: string | null }) => [
          e.action,
          e.status,
          e.comment,
        ],
      ),
    ).toEqual([
      ['sent', 'pending', null],
      ['rejected', 'rejected', NOTE],
      ['returnedToQueue', 'pending', null],
    ]);
    // It shows on the Waiting for review list again.
    const list = await call('GET', '/v1/moderation/stories?state=pending');
    expect(list.body.data.map((s: { id: string }) => s.id)).toContain(id);
    // Only from rejected.
    const again = await decide(id, 'return-to-queue', waitingAgain.tag);
    expect([again.status, again.body.code]).toEqual([409, 'wrong_status']);

    // Rejected again, then sent back: the person reads the new note and can change it.
    await rejectNow(id);
    const r2 = await open(id);
    expect((await decide(id, 'request-changes', r2.tag, {})).status).toBe(400);
    expect(
      (
        await decide(id, 'request-changes', r2.tag, {
          feedbackToSubmitter: 'Nearly there: please leave out the surname.',
        })
      ).status,
    ).toBe(200);
    expect(await statusOf(migrator, id)).toBe('editing');
    expect(
      await rows(
        ann,
        `SELECT VALUE currentStatus.comment FROM type::record('story', $id)`,
        { id },
      ),
    ).toEqual(['Nearly there: please leave out the surname.']);
    await run(ann, `UPDATE type::record('story', $id) SET title = 'Changed'`, {
      id,
    });
    await submit(ann, id);
    expect(await statusOf(migrator, id)).toBe('pending');
  });

  it('putting a rejected story back in the waiting list asks the AI check for a new rating; no other decision does, nor a refused one (REQ-AIC-037)', async () => {
    const id = await waiting();
    ratings.length = 0;
    await rejectNow(id);
    expect(ratings).toEqual([]);
    const { tag } = await open(id);
    expect((await decide(id, 'return-to-queue', tag)).status).toBe(200);
    expect((await decide(id, 'return-to-queue', tag)).status).toBe(412);
    expect(ratings).toMatchObject([
      { ratingId: expect.any(String), subject: { kind: 'story', id } },
    ]);
    expect(ratings[0].configId).toBeUndefined();
  });

  it('a decision stands when the AI check can’t be asked, and a rating that arrives refuses none (REQ-AIC-036)', async () => {
    const id = await waiting();
    await rejectNow(id);
    queueDown = true;
    try {
      const { tag } = await open(id);
      expect((await decide(id, 'return-to-queue', tag)).status).toBe(200);
    } finally {
      queueDown = false;
    }
    expect(await statusOf(migrator, id)).toBe('pending');

    const { story, tag } = await open(id);
    expect(story.aiCheck.runs).toEqual([]);
    await run(
      migrator,
      `CREATE ratingConfig:made_up CONTENT { version: 1, systemPrompt: 'Wibble',
         areas: [{ key: 'area-one', title: 'Area one', guidance: 'Plugh' }],
         model: 'jev-1.16.0', principles: sharingPrinciples:0, savedBy: user:boss };
       CREATE storyRating:made_up CONTENT { story: type::record('story', $id),
         config: ratingConfig:made_up, main: 20, areaScores: { 'area-one': 20 }, tookMs: 900 };`,
      { id },
    );
    expect((await open(id)).story.aiCheck).toMatchObject({
      state: 'rated',
      runs: [{ main: 20 }],
    });
    expect((await decide(id, 'approve', tag)).status).toBe(200);
  });

  it('a published story can’t be put back in the waiting list', async () => {
    const id = await waiting();
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    const refused = await decide(id, 'return-to-queue', (await open(id)).tag);
    expect([refused.status, refused.body.code]).toEqual([409, 'wrong_status']);
    expect(await statusOf(migrator, id)).toBe('approved');
  });

  /** Ann's video story with a picture, sent for review: its video's id at Bunny. */
  const videoStory = async () => {
    const id = `dec_${++n}`;
    const video = randomUUID();
    await draft(ann, id, { primaryFormat: 'video', body: undefined });
    await run(
      migrator,
      `CREATE type::record('storyFile', $video) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'video',
         contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d };
       UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $video);`,
      { id, video },
    );
    const pic = await grantImage(await t.service('api_user'), {
      story: id,
      person: 'ann',
      version: await versionOf(id),
    });
    expect(pic).toMatchObject({ ok: true });
    await submit(ann, id);
    return { id, video };
  };
  const versionOf = async (id: string) =>
    (
      await rows<number>(
        migrator,
        `SELECT VALUE version FROM type::record('story', $id)`,
        { id },
      )
    )[0];
  const remove = (id: string, who = ADMIN) =>
    call('DELETE', `/v1/moderation/stories/${id}`, { who });
  /** The story's picture folder, still queued for housekeeping's final pass. */
  const queuedFolder = (id: string) =>
    rows(migrator, `SELECT VALUE ref FROM pendingDeletion WHERE ref = $ref`, {
      ref: `stories/${id}/`,
    });

  it('an Admin deletes a story as its owner would (P1-11): its log, hearts and search row go, its picture folder at Bunny at once (DEL-1); a Moderator is refused (REQ-DAT-031)', async () => {
    const id = await waiting();
    expect((await decide(id, 'approve', (await open(id)).tag)).status).toBe(
      200,
    );
    // Bob hearts it.
    await run(
      await t.person('user_bob'),
      `CREATE favourite:ulid() CONTENT { person: $auth, story: type::record('story', $id) }`,
      { id },
    );

    // A Moderator has no Delete.
    expect(await remove(id, MOD)).toMatchObject({
      status: 403,
      body: { code: 'role_required' },
    });
    expect(await statusOf(migrator, id)).toBe('approved');

    expect((await remove(id)).status).toBe(204);
    expect(
      await rows(
        migrator,
        `RETURN [
           (SELECT id FROM type::record('story', $id)),
           (SELECT id FROM storyStatusLog WHERE story = type::record('story', $id)),
           (SELECT id FROM favourite WHERE story = type::record('story', $id)),
           (SELECT id FROM type::record('storySearch', $id))
         ]`,
        { id },
      ),
    ).toEqual([[], [], [], []]);
    // Its picture folder goes at Bunny at once and stays queued for housekeeping's final
    // pass, as for the owner's Delete (a PUT link may still be used).
    expect(bunny.folders).toContain(`stories/${id}/`);
    expect(await queuedFolder(id)).toEqual([`stories/${id}/`]);
    // Already gone.
    expect((await remove(id)).status).toBe(404);
  });

  it('an Admin deletes a story whose words and files changed after the page opened (DEL-3), and a draft never sent (REQ-MOD-085)', async () => {
    const { id, video } = await videoStory();
    await open(id, ADMIN);
    // Ann presses Edit, changes the words and picks a new picture meanwhile.
    await edit(ann, id);
    await run(
      ann,
      `UPDATE type::record('story', $id) SET title = 'A new title'`,
      {
        id,
      },
    );
    expect(
      await grantImage(await t.service('api_user'), {
        story: id,
        person: 'ann',
        version: await versionOf(id),
        name: 'b'.repeat(32),
        expectedImage: `stories/${id}/${'a'.repeat(32)}.webp`,
      }),
    ).toMatchObject({ ok: true });
    expect((await remove(id)).status).toBe(204);
    expect(
      await rows(migrator, `SELECT id FROM type::record('story', $id)`, { id }),
    ).toEqual([]);
    expect(bunny.videos).toContain(video);
    expect(bunny.folders).toContain(`stories/${id}/`);

    const never = `dec_${++n}`;
    await draft(ann, never);
    await open(never, ADMIN);
    expect((await remove(never)).status).toBe(204);
    expect(
      await rows(migrator, `SELECT id FROM type::record('story', $id)`, {
        id: never,
      }),
    ).toEqual([]);
  });

  it('Bunny down: an Admin’s Delete still succeeds, and the clean-up queue still holds the picture folder', async () => {
    const { id, video } = await videoStory();
    bunny.down = true;
    try {
      expect((await remove(id)).status).toBe(204);
    } finally {
      bunny.down = false;
    }
    expect(
      await rows(migrator, `SELECT id FROM type::record('story', $id)`, { id }),
    ).toEqual([]);
    expect(bunny.videos).not.toContain(video);
    expect(bunny.folders).not.toContain(`stories/${id}/`);
    // Housekeeping deletes the folder from the queue; the video, no story's now, goes in the
    // nightly orphan sweep, which goes by Bunny's own list.
    expect(await queuedFolder(id)).toEqual([`stories/${id}/`]);
    expect(
      await rows(
        migrator,
        `SELECT VALUE record::id(id) FROM type::record('storyFile', $video)`,
        { video },
      ),
    ).toEqual([]);
  });

  it('Bunny stalled: an Admin’s Delete answers once its wait for Bunny runs out, and the clean-up still has the files', async () => {
    const { id, video } = await videoStory();
    bunny.stalled = true;
    try {
      // Bunny never answers; without the wait's limit this request would never end.
      expect((await remove(id)).status).toBe(204);
    } finally {
      bunny.stalled = false;
    }
    expect(
      await rows(migrator, `SELECT id FROM type::record('story', $id)`, { id }),
    ).toEqual([]);
    expect(await queuedFolder(id)).toEqual([`stories/${id}/`]);
    expect(
      await rows(
        migrator,
        `SELECT VALUE record::id(id) FROM type::record('storyFile', $video)`,
        { video },
      ),
    ).toEqual([]);
  });

  it('a User is refused on every decision (REQ-MOD-019)', async () => {
    const id = await waiting();
    const { tag } = await open(id);
    for (const what of [
      'approve',
      'request-changes',
      'reject',
      'hide',
      'show',
      'return-to-queue',
    ] as const) {
      const refused = await decide(
        id,
        what,
        tag,
        { feedbackToSubmitter: NOTE, reason: NOTE },
        { role: 'User', sub: 'user_ann' },
      );
      expect([refused.status, refused.body.code], what).toEqual([
        403,
        'role_required',
      ]);
    }
    expect(await statusOf(migrator, id)).toBe('pending');
  });
});
