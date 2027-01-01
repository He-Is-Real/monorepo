import { API_OPTIONS } from '@heisreal/http';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  agreeAll,
  createPeople,
  draft,
  grantImage,
  shareStory,
  grantUpload,
  processed,
  rows,
  run,
  step,
  STORY_TEXT_PADDING,
  submit,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { MediaUrls, signCdnUrl } from '@heisreal/story-cards';
import { RecordId, type Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { SITE_URL } from '../src/app/export/export.controller';
import {
  CLERK_BACKEND,
  type ClerkBackend,
  clerkProfile,
} from '../src/app/erasure/clerk-backend';
import {
  BUNNY_STREAM,
  BunnyStreamApi,
} from '@heisreal/story-cards/bunny-stream';

/**
 * "Download my data" (M2 plan PR 12; Art 15, Art 20) through api-user's real AppModule and a real
 * SurrealDB. The database is the behaviour: Ann has data of every kind a person can have, and the
 * file must hold all of it (checked against what the database holds, read as the migrator) and
 * nothing of Bob's, though Bob's data touches hers (he hearts her story, she hearts his). Clerk's
 * Backend API is an in-memory stand-in answering as Clerk does; Bunny Stream's API is stubbed at
 * its HTTP boundary (api-user's real client asks it which MP4 copies a video has); media links are
 * signed with test keys. Every answer is checked against api-user.yaml.
 */
class FakeBunnyApi {
  /** Each video's `GET /library/42/videos/{id}` answer, as Bunny gives it. */
  readonly videos = new Map<string, Record<string, unknown>>();
  readonly asked: string[] = [];
  failing = false;
  readonly fetch: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const id = /^\/library\/42\/videos\/([^/]+)$/.exec(url.pathname)?.[1];
    if (url.origin !== 'https://video.bunnycdn.com' || !id) {
      throw new Error(`not in these tests: ${url}`);
    }
    this.asked.push(id);
    if (this.failing) return new Response('', { status: 503 });
    const video = this.videos.get(id);
    return video
      ? Response.json({ guid: id, ...video })
      : new Response('', { status: 404 });
  };
}

/** Clerk's `GET /users/{id}` as Clerk answers it, for whoever is asked about. */
class FakeClerk implements ClerkBackend {
  failing = false;
  readonly asked: string[] = [];
  async deleteUser() {
    throw new Error('not in these tests');
  }
  async webhookKey() {
    return null;
  }
  passIssuer() {
    return null;
  }
  async getUser(id: string) {
    this.asked.push(id);
    if (this.failing) throw new Error('Clerk user read answered 503');
    const who = id.slice('user_'.length);
    return clerkProfile(id, {
      id,
      first_name: `First-${who}`,
      last_name: null,
      username: null,
      primary_email_address_id: 'idn_1',
      email_addresses: [
        {
          id: 'idn_1',
          email_address: `${who}@example.org`,
          verification: { status: 'verified' },
        },
      ],
      phone_numbers: [],
      external_accounts: [
        { provider: 'oauth_google', email_address: `${who}@example.org` },
      ],
      has_image: false,
      image_url: 'https://img.clerk.com/default',
      two_factor_enabled: false,
      private_metadata: { secret: 'PRIVATE-META-q8' },
      created_at: Date.UTC(2026, 9, 1),
      last_sign_in_at: Date.UTC(2026, 9, 30),
      last_active_at: Date.UTC(2026, 9, 31),
    });
  }
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** The site's public origin (web_site_url) that story-page links start with. */
const SITE = 'https://site.example.org';

describe('download my data', () => {
  const contract = new Contract('api-user.yaml');
  const clerkApi = new FakeClerk();
  const bunnyApi = new FakeBunnyApi();
  let t: TestDatabase;
  let clerk: TestClerk;
  let migrator: Surreal;
  let admin: Surreal;
  let apiUser: Surreal;
  let app: INestApplication;
  let url: string;
  let keySeq = 0;

  async function call(
    method: string,
    path: string,
    who: string,
    init: RequestInit = {},
    claims?: Record<string, unknown>,
  ) {
    const res = await fetch(`${url}${path}`, {
      ...init,
      method,
      headers: {
        authorization: `Bearer ${clerk.token(`user_${who}`, claims)}`,
        ...(init.headers as Record<string, string>),
      },
    });
    expect(await contract.check(method, res), `${method} ${path}`).toEqual([]);
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      text,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (text ? JSON.parse(text) : undefined) as any,
    };
  }

  /** A draft through the API itself, so it leaves an idempotency key as a real one does. */
  async function createThroughApi(who: string, title: string) {
    const key = `export-key-${who}-${++keySeq}-${'x'.repeat(16)}`;
    const res = await call('POST', '/v1/stories', who, {
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({
        title,
        primaryFormat: 'written',
        themeIds: ['healing'],
        body: `${title}${STORY_TEXT_PADDING}`,
      }),
    });
    expect(res.status).toBe(201);
    return { id: res.body.id as string, key };
  }

  /**
   * A moderator's decision on a story, as moderation will record it (M3): api-admin's status
   * entries, deciding straight from pending.
   */
  async function decide(
    id: string,
    decision: 'approve' | 'request_changes' | 'reject',
    feedback?: string,
    { loaded = false }: { loaded?: boolean } = {},
  ) {
    // Moderator modq7, whom the file must never name.
    const by = new RecordId('user', 'modq7');
    await step(
      // `loaded`: as the migrator loads it, with no media wait (a file uploaded moments ago,
      // which no moderator may approve yet, not even with approve anyway).
      loaded ? migrator : admin,
      id,
      {
        approve: 'approved',
        reject: 'rejected',
        request_changes: 'changesRequested',
      }[decision],
      {
        by,
        ...(feedback ? { comment: feedback } : {}),
        ...(loaded ? { actor: 'moderator' } : {}),
      },
    );
  }

  /** Everything the database holds of a person, read as the migrator: the ground truth. */
  const truth = (who: string) =>
    rows<Record<string, unknown[]>>(
      migrator,
      `LET $u = type::record('user', $who);
       RETURN {
         stories: (SELECT VALUE record::id(id) FROM story WHERE submitter = $u),
         history: (SELECT VALUE record::id(story) + ' ' + status + ' ' + actor
           FROM storyStatusLog WHERE story.submitter = $u),
         agreements: (SELECT VALUE [record::id(termsOfUse), record::id(testimonyConsent),
           record::id(sharingPrinciples)]
           FROM ONLY $u),
         hearts: (SELECT VALUE record::id(story) FROM favourite WHERE person = $u),
         submissions: (SELECT VALUE at FROM submissionLog WHERE person = $u),
         recentUploads: (SELECT VALUE format FROM uploadLog WHERE person = $u),
         uploads: (SELECT VALUE record::id(id) FROM storyFile WHERE person = $u),
         keys: (SELECT VALUE record::id(id)[2] FROM idempotencyKey WHERE record::id(id)[1] = $u)
       }`,
      { who },
    ).then((r) => r.at(-1) as Record<string, unknown[]>);

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    migrator = await t.migrator();
    admin = await t.service('api_admin');
    apiUser = await t.service('api_user');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(apiUser)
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
      .overrideProvider(BUNNY_STREAM)
      .useValue(new BunnyStreamApi('42', 'library-key', bunnyApi.fetch))
      .overrideProvider(CLERK_BACKEND)
      .useValue(clerkApi)
      .overrideProvider(SITE_URL)
      .useValue(SITE)
      // Signing on, with test keys (the media link signer).
      .overrideProvider(MediaUrls)
      .useValue(
        new MediaUrls({
          config: {
            streamLibraryId: '42',
            streamCdnHost: 'vz-test.b-cdn.net',
            imagesCdnHost: 'images-test.b-cdn.net',
            streamTokenKeySecret: 'stream-key',
            imagesTokenKeySecret: 'images-key',
          },
          streamKey: 'stream-token-key',
          imagesKey: 'images-token-key',
        }),
      )
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    await createPeople(t, { modq7: 'user_modq7' });
    await run(
      admin,
      `CREATE theme:healing SET name = 'Healing', category = themeCategory:other`,
    );
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('holds everything of mine, in every status and table, and nothing of anyone else’s (REQ-PRO-028, REQ-PRO-029, REQ-PRO-032, REQ-PRO-033, REQ-PRO-034, REQ-PRO-036, REQ-PRO-037, REQ-PRO-038)', async () => {
    await createPeople(t, { ann: 'user_ann', zqx: 'user_zqx' });
    const ann = await t.person('user_ann');
    const zed = await t.person('user_zqx');
    await agreeAll(ann);
    await agreeAll(zed);
    // Ann: an admin's limits for her alone. Zed: trusted, with limits of his own.
    await run(
      migrator,
      `CREATE submitterLimits:ann SET user = user:ann, trusted = true, uploadRequestsPerHour = 20;
       CREATE submitterLimits:zqx SET user = user:zqx, trusted = true, uploadRequestsPerHour = 33;`,
    );

    // Ann's stories: a draft with a picture, one waiting, one sent back with feedback, one
    // rejected, one published (and hearted by Zed), and a video draft with its upload.
    // A picture comes only through an upload grant (api-user's login), in the story's folder.
    const picture = async (id: string, width: number, height: number) => {
      const [version] = await rows<number>(
        migrator,
        `SELECT VALUE version FROM type::record('story', $id)`,
        { id },
      );
      expect(
        await grantImage(apiUser, {
          story: id,
          person: 'ann',
          version,
          width,
          height,
        }),
      ).toMatchObject({ ok: true });
      return `stories/${id}/${'a'.repeat(32)}.webp`;
    };
    const annDraft = await createThroughApi('ann', 'Ann draft');
    await run(ann, `UPDATE type::record('story', $id) SET bylineName = 'Ann'`, {
      id: annDraft.id,
    });
    const draftPicture = await picture(annDraft.id, 800, 600);
    const annWaiting = await createThroughApi('ann', 'Ann waiting');
    await submit(ann, annWaiting.id);
    const annBack = await createThroughApi('ann', 'Ann sent back');
    await submit(ann, annBack.id);
    await decide(annBack.id, 'request_changes', 'Please say a little more.');
    const annNo = await createThroughApi('ann', 'Ann rejected');
    await submit(ann, annNo.id);
    await decide(annNo.id, 'reject', 'Not for this site, sorry.');
    const annLive = await createThroughApi('ann', 'Ann live');
    const livePicture = await picture(annLive.id, 640, 480);
    // Plan 4e: she ticks the social media sharing box for this story, and only this one.
    expect(await shareStory(ann, `story:${annLive.id}`)).toHaveLength(1);
    await submit(ann, annLive.id);
    await processed(await t.service('workflow'), annLive.id);
    // Its picture was uploaded moments ago: the approval is loaded as given.
    await decide(annLive.id, 'approve', undefined, { loaded: true });
    // Its picture stops being ready, then is again: the system hides it and shows it again.
    await run(
      await t.service('workflow'),
      `UPDATE (SELECT VALUE image.file FROM ONLY type::record('story', $id)) SET processing = 'failed'`,
      { id: annLive.id },
    );
    await processed(await t.service('workflow'), annLive.id);
    const annVideo = randomUUID();
    await draft(ann, 'ann_video', { primaryFormat: 'video', body: undefined });
    expect(
      await grantUpload(apiUser, {
        video: annVideo,
        story: 'ann_video',
        person: 'ann',
        version: 1,
      }),
    ).toMatchObject({ ok: true });
    await processed(await t.service('workflow'), 'ann_video');
    // Transcribed (TC1): the result writer stored its paragraphs.
    const annTranscript = [
      { startMs: 0, text: 'I grew up in a small town.' },
      { startMs: 4200, text: 'Then everything changed.' },
    ];
    await run(
      await t.service('workflow'),
      `UPDATE type::record('storyFile', $video) SET transcript = $transcript`,
      { video: annVideo, transcript: annTranscript },
    );
    // Encoded since the library makes MP4 copies: one per resolution.
    bunnyApi.videos.set(annVideo, {
      status: 4,
      length: 30,
      hasMP4Fallback: true,
      availableResolutions: '360p,480p,720p',
    });
    // Encoded before then: no MP4 copy.
    const annOldVideo = randomUUID();
    await draft(ann, 'ann_old_video', {
      primaryFormat: 'video',
      body: undefined,
    });
    await grantUpload(apiUser, {
      video: annOldVideo,
      story: 'ann_old_video',
      person: 'ann',
      version: 1,
    });
    bunnyApi.videos.set(annOldVideo, {
      status: 4,
      length: 30,
      hasMP4Fallback: false,
      availableResolutions: '360p,480p,720p',
    });

    // An audio story, whose file Bunny made MP4 copies of too.
    // It replaced an earlier upload, which is still listed but no longer the story's.
    const annReplaced = randomUUID();
    const annAudio = randomUUID();
    await draft(ann, 'ann_audio', { primaryFormat: 'audio', body: undefined });
    for (const [i, video] of [annReplaced, annAudio].entries()) {
      expect(
        await grantUpload(apiUser, {
          video,
          story: 'ann_audio',
          person: 'ann',
          version: i + 1,
          format: 'audio',
        }),
      ).toMatchObject({ ok: true });
    }
    bunnyApi.videos.set(annAudio, {
      status: 4,
      length: 30,
      hasMP4Fallback: true,
      availableResolutions: '360p',
    });

    // Zed's stories: a secret draft, a video and a published one, which Ann hearts; he hearts hers.
    const ZED_TEXT = 'ZQXSECRET words nobody else may read';
    const zedDraft = await createThroughApi('zqx', ZED_TEXT);
    const zedVideo = randomUUID();
    await draft(zed, 'zqx_video', { primaryFormat: 'video', body: undefined });
    await grantUpload(apiUser, {
      video: zedVideo,
      story: 'zqx_video',
      person: 'zqx',
      version: 1,
    });
    const zedLive = await createThroughApi('zqx', 'Shared story');
    await submit(zed, zedLive.id);
    await decide(zedLive.id, 'approve');
    await run(
      ann,
      `CREATE favourite:ulid() SET person = $auth, story = type::record('story', $id)`,
      {
        id: zedLive.id,
      },
    );
    await run(
      zed,
      `CREATE favourite:ulid() SET person = $auth, story = type::record('story', $id)`,
      {
        id: annLive.id,
      },
    );

    const before = Date.now();
    const res = await call('GET', '/v1/account/export', 'ann');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="he-is-real-my-data-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    const file = res.body;
    const held = await truth('ann');

    // Complete: every row the database holds of Ann, in each table.
    expect(file.account).toMatchObject({ id: 'ann', role: 'User' });
    expect(file.signIn).toMatchObject({
      clerkUserId: 'user_ann',
      firstName: 'First-ann',
      emailAddresses: [
        { emailAddress: 'ann@example.org', primary: true, verified: true },
      ],
      connectedAccounts: [
        { provider: 'oauth_google', emailAddress: 'ann@example.org' },
      ],
      profileImageUrl: null,
    });
    expect(clerkApi.asked).toEqual(['user_ann']);
    expect(file.stories.map((s: { id: string }) => s.id).sort()).toEqual(
      [...held['stories']].sort(),
    );
    expect(
      Object.fromEntries(
        file.stories.map((s: { id: string; status: string }) => [
          s.id,
          s.status,
        ]),
      ),
    ).toEqual({
      [annDraft.id]: 'editing',
      [annWaiting.id]: 'pending',
      [annBack.id]: 'editing',
      [annNo.id]: 'rejected',
      [annLive.id]: 'approved',
      ann_video: 'editing',
      ann_old_video: 'editing',
      ann_audio: 'editing',
    });
    // The versions she agreed to, and when (plan 4e).
    expect(held['agreements']).toEqual([0, 0, 0]);
    expect(file.agreements).toEqual({
      termsOfUse: { version: 0, agreedAt: expect.any(String) },
      testimonyConsent: { version: 0, agreedAt: expect.any(String) },
      sharingPrinciples: { version: 0, agreedAt: expect.any(String) },
    });
    // Same-millisecond rows may come in either order: compare what is there.
    expect(
      file.favourites.map((f: { storyId: string }) => f.storyId).sort(),
    ).toEqual([...held['hearts']].sort());
    expect(file.submissions).toHaveLength(held['submissions'].length);
    expect(held['submissions']).toHaveLength(4);
    // What the upload limits count: when, and the kind of file, never which story.
    expect(held['recentUploads'].length).toBeGreaterThan(0);
    expect(
      file.recentUploads.map((u: { format: string }) => u.format).sort(),
    ).toEqual([...held['recentUploads']].sort());
    for (const u of file.recentUploads) {
      expect(Object.keys(u).sort()).toEqual(['at', 'format']);
    }
    expect(
      file.uploads
        .map(
          (u: { bunnyVideoId: string | null; imagePath: string | null }) =>
            u.bunnyVideoId ?? u.imagePath,
        )
        .sort(),
    ).toEqual([...held['uploads']].sort());
    // Ann's two pictures are uploads too, by their path.
    expect(
      file.uploads
        .filter((u: { format: string }) => u.format === 'image')
        .map((u: { imagePath: string }) => u.imagePath)
        .sort(),
    ).toEqual([draftPicture, livePicture].sort());
    // The player's links open only inside a page, so the file has none. The uploads have no link
    // to a video at all: a story's video or audio is downloaded from its story.
    expect(res.text).not.toContain('playbackUrl');
    expect(res.text).not.toContain('player.mediadelivery.net');
    expect(file.uploads.length).toBeGreaterThan(0);
    expect(JSON.stringify(file.uploads)).not.toMatch(/https?:|mp4Url/);
    expect(file.about.sections.uploads).toContain('"stories"');
    // A transcribed file carries its transcript as stored; every other upload has none.
    expect(
      file.uploads.map(
        (u: { bunnyVideoId: string | null; transcript: unknown }) => [
          u.bunnyVideoId,
          u.transcript,
        ],
      ),
    ).toEqual(
      file.uploads.map((u: { bunnyVideoId: string | null }) => [
        u.bunnyVideoId,
        u.bunnyVideoId === annVideo ? annTranscript : null,
      ]),
    );
    expect(file.requestKeys.map((k: { key: string }) => k.key).sort()).toEqual(
      [...held['keys']].sort(),
    );
    expect(held['keys']).toHaveLength(5);
    // Every entry of her stories' status logs, never who moderated.
    const history = file.stories.flatMap(
      (s: { id: string; statusHistory: Record<string, unknown>[] }) =>
        s.statusHistory.map((e) => `${s.id} ${e['status']} ${e['actor']}`),
    );
    expect(history.sort()).toEqual([...held['history']].sort());
    expect(JSON.stringify(file)).not.toMatch(/"by"/);
    expect(JSON.stringify(file)).not.toMatch(/skippedMediaWait/);

    // Each part as the person sees it.
    const story = (id: string) =>
      file.stories.find((s: { id: string }) => s.id === id);
    expect(story(annDraft.id)).toMatchObject({
      title: 'Ann draft',
      body: `Ann draft${STORY_TEXT_PADDING}`,
      bylineName: 'Ann',
      themes: [{ id: 'healing', name: 'Healing' }],
      onSiteNow: false,
      // No page link while the story is not on the site.
      pageUrl: null,
      image: {
        width: 800,
        height: 600,
        // The database keeps every picture in its own story's folder, so the person's own
        // picture is signed for them, published or not.
        url: expect.stringContaining(`/${draftPicture}?token=HS256-`),
      },
    });
    expect(story(annDraft.id).deletesAt).not.toBeNull();
    expect(story(annBack.id)).toMatchObject({
      rejectionFeedback: 'Please say a little more.',
      statusHistory: [
        { action: 'sent', status: 'pending', actor: 'person', comment: null },
        {
          action: 'changesRequested',
          status: 'editing',
          actor: 'moderator',
          comment: 'Please say a little more.',
          storyVersion: expect.any(Number),
          at: expect.any(String),
          publishedAt: null,
          hiddenReason: null,
        },
      ],
    });
    // Plan 4e: each story's own social media sharing box.
    expect(story(annLive.id).socialMediaSharingConsent).toEqual({
      version: 0,
      agreedAt: expect.any(String),
    });
    expect(story(annDraft.id).socialMediaSharingConsent).toBeNull();
    expect(story(annLive.id)).toMatchObject({
      onSiteNow: true,
      pageUrl: `${SITE}/stories/${story(annLive.id).slug}`,
      publishedAt: expect.any(String),
      statusHistory: [
        { action: 'sent', status: 'pending', actor: 'person' },
        {
          action: 'approved',
          status: 'approved',
          actor: 'moderator',
          publishedAt: expect.any(String),
        },
        {
          action: 'hiddenBySystem',
          status: 'hidden',
          actor: 'system',
          hiddenReason: 'media_unavailable',
        },
        {
          action: 'shownBySystem',
          status: 'approved',
          actor: 'system',
          publishedAt: expect.any(String),
        },
      ],
      image: {
        width: 640,
        height: 480,
        url: expect.stringMatching(
          new RegExp(
            `^https://images-test\\.b-cdn\\.net/${livePicture}\\?token=HS256-`,
          ),
        ),
      },
    });
    // Media as links and ids, never bytes: every link expires in 7 days (Joel, 2026-11-06, B).
    const [clip] = story('ann_video').media;
    expect(clip).toMatchObject({
      format: 'video',
      bunnyVideoId: annVideo,
      processing: 'ready',
    });
    const expires =
      Number(new URL(clip.mp4Url).searchParams.get('expires')) * 1000;
    expect(expires).toBe(new Date(file.about.linksExpireAt).getTime());
    expect(expires - before).toBeGreaterThan(WEEK_MS - 60_000);
    expect(expires - before).toBeLessThanOrEqual(WEEK_MS + 60_000);
    // Her video as a file: the largest MP4 copy Bunny made, signed with the Stream zone's
    // key for that file alone, expiring with the rest.
    expect(clip.mp4Url).toBe(
      signCdnUrl(
        'vz-test.b-cdn.net',
        `${annVideo}/play_720p.mp4`,
        'stream-token-key',
        expires / 1000,
      ),
    );
    expect(clip.mp4Url).toMatch(
      new RegExp(
        `^https://vz-test\\.b-cdn\\.net/${annVideo}/play_720p\\.mp4\\?token=HS256-[A-Za-z0-9_-]+&expires=${expires / 1000}$`,
      ),
    );
    // Her audio too.
    expect(story('ann_audio').media).toEqual([
      expect.objectContaining({
        format: 'audio',
        bunnyVideoId: annAudio,
        mp4Url: signCdnUrl(
          'vz-test.b-cdn.net',
          `${annAudio}/play_360p.mp4`,
          'stream-token-key',
          expires / 1000,
        ),
      }),
    ]);
    // None for a video encoded before the library made MP4 copies; the file says why.
    expect(story('ann_old_video').media).toEqual([
      expect.objectContaining({ bunnyVideoId: annOldVideo, mp4Url: null }),
    ]);
    expect(file.about.sections.stories).toContain('"mp4Url"');
    // Bunny does keep the original, and the file says so (REQ-SHR-120, REQ-PRO-033).
    expect(file.about.notIncluded.join(' ')).toContain(
      'Bunny keeps the original file of each video until the video is deleted',
    );
    // Bunny was asked only about the files her stories have now, not the one she replaced.
    expect(
      file.uploads.map((u: { bunnyVideoId: string }) => u.bunnyVideoId),
    ).toContain(annReplaced);
    expect(bunnyApi.asked.sort()).toEqual(
      [annVideo, annOldVideo, annAudio].sort(),
    );
    expect(
      file.uploads.find((u: { storyId: string }) => u.storyId === 'ann_video'),
    ).toMatchObject({
      imagePath: null,
      storyId: 'ann_video',
      format: 'video',
      contentType: 'video/mp4',
      sizeBytes: 1_000_000,
    });
    expect(file.favourites).toEqual([
      {
        storyId: zedLive.id,
        heartedAt: expect.any(String),
        pageUrl: expect.stringMatching(
          new RegExp(`^${SITE.replaceAll('.', '\\.')}/stories/[^/]+$`),
        ),
      },
    ]);
    // When it was hearted is read back from the heart's ULID id.
    const heartedAt = Date.parse(file.favourites[0].heartedAt);
    expect(heartedAt).toBeGreaterThan(Date.now() - 10 * 60_000);
    expect(heartedAt).toBeLessThanOrEqual(Date.now());
    expect(file.limits).toMatchObject({
      trusted: true,
      overrides: { uploadRequestsPerHour: 20 },
      effective: { uploadRequestsPerHour: 20, openDraftsMax: null },
    });
    expect(Object.keys(file.about.sections).sort()).toEqual(
      Object.keys(file)
        .filter((k) => k !== 'about')
        .sort(),
    );

    // Nothing of anyone else's: not Zed, not his words, ids, video, keys or hearts; not who moderated.
    const zedHeld = await truth('zqx');
    // Zed's id as it would appear (a record link, his Clerk id, a quoted key): a bare "zqx" can
    // turn up by chance inside a random id or signature.
    const zedOnly = [
      'user:zqx',
      'user_zqx',
      '"zqx"',
      ZED_TEXT,
      zedDraft.id,
      zedVideo,
      'zqx_video',
      ...(zedHeld['keys'] as string[]),
      'modq7',
      'PRIVATE-META-q8',
    ].map(String);
    // The same forms of Ann's own id do appear in her export, so the needles would catch Zed's.
    expect(
      ['user:ann', 'user_ann', '"ann"'].filter((n) => res.text.includes(n)),
    ).not.toEqual([]);
    for (const needle of zedOnly) {
      expect([
        needle,
        res.text.toLowerCase().includes(needle.toLowerCase()),
      ]).toEqual([needle, false]);
    }
    // Zed's own copy has his heart on Ann's story, and none of her stories.
    const theirs = (await call('GET', '/v1/account/export', 'zqx')).body;
    expect(
      theirs.favourites.map((f: { storyId: string }) => f.storyId),
    ).toEqual([annLive.id]);
    expect(theirs.stories.map((s: { id: string }) => s.id).sort()).toEqual(
      [...zedHeld['stories']].sort(),
    );
    expect(theirs.limits.overrides.uploadRequestsPerHour).toBe(33);

    // All or nothing: if Bunny can't say which MP4 copies her videos have, 503 and no file.
    bunnyApi.failing = true;
    try {
      const down = await call('GET', '/v1/account/export', 'ann');
      expect([down.status, down.body.code]).toEqual([
        503,
        'export_unavailable',
      ]);
      expect(down.headers.get('content-disposition')).toBeNull();
    } finally {
      bunnyApi.failing = false;
    }
  });

  it('holds no AI rating of my stories, nor does any answer about one', async () => {
    await createPeople(t, { eve: 'user_eve' });
    const eve = await t.person('user_eve');
    await agreeAll(eve);
    await draft(eve, 'eve_s');
    await submit(eve, 'eve_s');
    const answers = async () =>
      Promise.all(
        [
          '/v1/account/export',
          '/v1/account/stories',
          '/v1/account/stories/eve_s',
        ].map(async (path) => {
          const res = await call('GET', path, 'eve');
          expect(res.status, path).toBe(200);
          return res.body;
        }),
      );
    const withoutTime = (body: unknown) =>
      JSON.stringify(body).replace(/"[a-zA-Z]+At":"[^"]*"/g, '');
    const before = await answers();
    await run(
      migrator,
      `CREATE ratingConfig:one CONTENT { version: 1, systemPrompt: 'Wibble', model: 'model-1',
         areas: [{ key: 'one', title: 'Area one', guidance: 'Quux' }],
         principles: sharingPrinciples:0, savedBy: user:eve };
       CREATE storyRating CONTENT { story: story:eve_s, config: ratingConfig:one, main: 41,
         areaScores: { one: 41 }, tookMs: 9137 };`,
    );
    expect((await answers()).map(withoutTime)).toEqual(before.map(withoutTime));
  });

  it('says what it leaves out, the AI check’s numbers among it, and why (REQ-PRO-035)', async () => {
    await createPeople(t, { lea: 'user_lea' });
    const res = await call('GET', '/v1/account/export', 'lea');
    expect(res.status).toBe(200);
    const { notIncluded } = res.body.about;
    for (const leftOut of [
      /^Who moderated your stories\./,
      /^The numbers our automated AI check gives your stories\. They are working notes used in reviewing a story, and we don’t show them to you on the site or in this file\.$/,
      /^Your sign-in sessions and devices/,
      /^Anyone else’s data/,
    ]) {
      expect(notIncluded).toContainEqual(expect.stringMatching(leftOut));
    }
  });

  it('says an Admin has no upload-count or hourly limit, and what an admin set for them all the same (REQ-SHR-190, REQ-PRO-028)', async () => {
    await createPeople(t, { ada: 'user_ada' });
    await run(
      migrator,
      `CREATE submitterLimits:ada SET user = user:ada, uploadRequestsPerHour = 7`,
    );
    const limits = async (claims?: Record<string, unknown>) =>
      (await call('GET', '/v1/account/export', 'ada', {}, claims)).body.limits;
    const admin = await limits({
      role: 'Admin',
      email: 'ada@heisreal.today',
      email_verified: true,
    });
    expect(admin).toMatchObject({
      overrides: { uploadRequestsPerHour: 7 },
      effective: {
        uploadRequestsPerHour: null,
        uploadsPer7Days: null,
        openDraftsMax: 3,
        submissionsPer7Days: 1,
      },
    });
    expect((await limits()).effective).toMatchObject({
      uploadRequestsPerHour: 7,
      uploadsPer7Days: 5,
    });
  });

  it('holds the address each of my recent stories was sent from, and never anyone else’s (block list, BL-4) (REQ-ACS-008, REQ-PRO-030, REQ-PRO-031)', async () => {
    await createPeople(t, { ipa: 'user_ipa', ipz: 'user_ipz' });
    await agreeAll(await t.person('user_ipa'));
    await agreeAll(await t.person('user_ipz'));
    /** A story sent through the API, from `ip` as Google's front end saw it. */
    const sendFrom = async (who: string, ip: string) => {
      const { id } = await createThroughApi(who, `Sent by ${who}`);
      const [version] = await rows<number>(
        migrator,
        `SELECT VALUE version FROM type::record('story', $id)`,
        { id },
      );
      const res = await call('POST', `/v1/stories/${id}/submit`, who, {
        headers: {
          // The sign-in's verified email: kept with the story.
          authorization: `Bearer ${clerk.token(`user_${who}`, { email: `${who}@example.com`, email_verified: true })}`,
          'if-match': `"${version}"`,
          'idempotency-key': `export-ip-${who}-${++keySeq}-${'x'.repeat(16)}`,
          'x-forwarded-for': ip,
        },
      });
      expect(res.status).toBe(200);
      return id;
    };
    const recent = await sendFrom('ipa', '203.0.113.31');
    const theirs = await sendFrom('ipz', '198.51.100.32');
    // One she sent 31 days ago (as dev-seed's history loads it): its address is no longer kept.
    await draft(await t.person('user_ipa'), 'ipa_old');
    await run(
      migrator,
      `CREATE storyStatusLog CONTENT { story: story:ipa_old, action: 'sent', actor: 'person',
         at: time::now() - 31d, senderIp: '203.0.113.33', senderEmail: 'ipa@example.com' }`,
    );
    // A moderator sends her recent story back: the entry names the staff member, which her file
    // never shows.
    await run(
      await t.service('api_admin'),
      `CREATE storyStatusLog CONTENT { story: type::record('story', $id), action: 'changesRequested',
         comment: 'A little more, please', by: user:staffer, staffEmail: 'staffer@heisreal.today' }`,
      { id: recent },
    );

    const file = (await call('GET', '/v1/account/export', 'ipa')).body;
    const history = (id: string) =>
      file.stories.find((s: { id: string }) => s.id === id).statusHistory;
    expect(history(recent)).toEqual([
      expect.objectContaining({
        action: 'sent',
        senderIp: '203.0.113.31',
        senderEmail: 'ipa@example.com',
      }),
      expect.objectContaining({
        action: 'changesRequested',
        actor: 'moderator',
        senderEmail: null,
      }),
    ]);
    // The address goes after 30 days; the email stays as long as the story.
    expect(history('ipa_old')).toEqual([
      expect.objectContaining({
        action: 'sent',
        senderIp: null,
        senderEmail: 'ipa@example.com',
      }),
    ]);
    expect(file.about.sections.stories).toContain('"senderIp"');
    expect(file.about.sections.stories).toContain('"senderEmail"');
    const text = JSON.stringify(file);
    expect(text).not.toContain('staffer@heisreal.today');
    expect(text).not.toContain('staffEmail');
    expect(text).not.toContain('203.0.113.33');
    expect(text).not.toContain('198.51.100.32');
    expect(text).not.toContain(theirs);
    // His own file has his address, and not hers.
    const his = JSON.stringify(
      (await call('GET', '/v1/account/export', 'ipz')).body,
    );
    expect(his).toContain('198.51.100.32');
    expect(his).not.toContain('203.0.113.31');
    expect(his).toContain('ipz@example.com');
    expect(his).not.toContain('ipa@example.com');
  });

  it('is all or nothing: when Clerk can’t answer, 503 and no file (REQ-PRO-036)', async () => {
    await createPeople(t, { cy: 'user_cy' });
    // Bunny is only asked about videos: with none, Bunny being down doesn't matter.
    bunnyApi.failing = true;
    clerkApi.failing = true;
    try {
      const res = await call('GET', '/v1/account/export', 'cy');
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'export_unavailable' });
      expect(res.headers.get('content-disposition')).toBeNull();
    } finally {
      clerkApi.failing = false;
    }
    // Someone with nothing but an account gets the empty parts, explained.
    const { body } = await call('GET', '/v1/account/export', 'cy');
    expect(body).toMatchObject({
      account: { id: 'cy' },
      stories: [],
      agreements: {
        termsOfUse: null,
        testimonyConsent: null,
        sharingPrinciples: null,
      },
      favourites: [],
      submissions: [],
      uploads: [],
      requestKeys: [],
      limits: { trusted: false, overrides: null, overridesChangedAt: null },
    });
    bunnyApi.failing = false;
  });
});
