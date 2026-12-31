import { API_OPTIONS } from '@heisreal/http';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  agree,
  agreeAll,
  createPeople,
  processed,
  publishVersion,
  rows,
  run,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { MediaUrls, tusSignature } from '@heisreal/story-cards';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import {
  BUNNY_STORAGE,
  BunnyImageStore,
} from '../src/app/stories/bunny-storage';
import {
  BUNNY_STREAM,
  type BunnyStream,
  signUpload,
  type StreamVideo,
} from '@heisreal/story-cards/bunny-stream';

/**
 * Video and audio uploads (M2 plan PR 7) through api-user's real AppModule, as /share calls it:
 * RequestUpload creates the video, puts it on the draft and signs a link for it; a new file
 * replaces it and deletes the old one; a resume signs the same video; the limits are
 * checked before anything is created; submit checks the file arrived and is within today's
 * limits. Bunny Stream is an in-memory stand-in (the dev behavioural suite uploads to the real
 * one); the database is real. Every answer is checked against api-user.yaml.
 */
class FakeStream implements BunnyStream {
  /** Each with its file's real size (`bytes`), whatever size was declared. */
  readonly videos = new Map<
    string,
    StreamVideo & { title: string; bytes: number }
  >();
  /** The answers to the next questions about a file's size: `null` is one without a size. */
  sizeAnswers: null[] = [];
  /** The videos whose file's size was asked. */
  readonly sizeAsked: string[] = [];
  /** Runs while a size is being asked for. */
  whileAsked?: () => Promise<unknown>;
  readonly deleted: string[] = [];
  async createVideo(title: string) {
    const id = randomUUID();
    this.videos.set(id, {
      title,
      status: 0,
      length: 0,
      mp4Height: null,
      thumbnailFileName: 'thumbnail.jpg',
      bytes: 2_000_000,
    });
    return id;
  }
  /** A copy, as Bunny's answer is: later changes at Bunny don't reach it. */
  async video(id: string) {
    const v = this.videos.get(id);
    return v ? { ...v } : null;
  }
  async originalBytes(id: string) {
    this.sizeAsked.push(id);
    await this.whileAsked?.();
    if (this.sizeAnswers.length) return this.sizeAnswers.shift() ?? null;
    return this.videos.get(id)?.bytes ?? null;
  }
  async deleteVideo(id: string) {
    this.videos.delete(id);
    this.deleted.push(id);
  }
  sign(videoId: string, endsAt: Date) {
    return signUpload('42', 'library-key', videoId, endsAt);
  }
  /** What Bunny would show once the browser's upload finished and it read the file. */
  arrived(id: string, length = 30, bytes = 2_000_000) {
    const v = this.videos.get(id);
    if (v) Object.assign(v, { status: 4, length, bytes });
  }
}

/**
 * Fault injection on api-user's own login: the next upload grant's write either commits and
 * its answer is lost on the way back (`lost`), or never reaches the database (`unsent`). Both
 * look the same to api-user: a connection that failed with no answer.
 */
const fault: { next?: 'lost' | 'unsent' } = {};
function withFaults(db: Surreal): Surreal {
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop !== 'query') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (sql: string, vars?: Record<string, unknown>) => {
        const mode = fault.next;
        if (!mode || !/CREATE (ONLY )?type::record\('storyFile'/.test(sql)) {
          return target.query(sql, vars);
        }
        fault.next = undefined;
        const responses = async () => {
          if (mode === 'lost') await target.query(sql, vars).json().responses();
          throw new Error('WebSocket closed before the answer arrived');
        };
        return { json: () => ({ responses }) };
      };
    },
  });
}

/**
 * The images zone over HTTP, answering as Bunny's S3 does: a HEAD says whether a file is there; a
 * GET with `Range: bytes=0-N` answers 206 with those bytes and `Content-Range: bytes 0-N/<size>`
 * (the picture check at submit). `down`: it answers 503 to everything. `reply`: the answer to a
 * GET for a file that's there, in its place (a zone answering oddly).
 */
class FakeZone {
  readonly files = new Map<string, Uint8Array>();
  asked = 0;
  down = false;
  reply: ((file: Uint8Array) => Response) | null = null;
  readonly fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    this.asked++;
    const url = new URL(String(input));
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    const path = decodeURIComponent(url.pathname.slice('/test-zone/'.length));
    if (this.down) return new Response('unavailable', { status: 503 });
    const file = this.files.get(path);
    if (!file) return new Response(null, { status: 404 });
    if (init?.method === 'HEAD') return new Response(null, { status: 200 });
    if (this.reply) return this.reply(file);
    const range = /^bytes=0-(\d+)$/.exec(
      new Headers(init?.headers).get('range') ?? '',
    );
    if (!range) return new Response(file.slice(), { status: 200 });
    if (file.length === 0) return new Response(null, { status: 416 });
    const part = file.slice(0, Number(range[1]) + 1);
    return new Response(part, {
      status: 206,
      headers: {
        'content-range': `bytes 0-${part.length - 1}/${file.length}`,
      },
    });
  }) as typeof fetch;
}

/**
 * A WebP of `size` bytes as browsers make them (headers seen 2026-11-09): Chrome's `VP8X` with an
 * sRGB colour profile (flags 0x20, plus 0x10 with transparency), Firefox's lossy `VP8 `, or a
 * lossless `VP8L`. The rest is zeros: the check reads only the first 40 bytes.
 */
function webp({
  size = 40_000,
  width = 1200,
  height = 900,
  chunk = 'VP8X',
  flags = 0x20,
}: {
  size?: number;
  width?: number;
  height?: number;
  chunk?: 'VP8X' | 'VP8 ' | 'VP8L';
  flags?: number;
} = {}): Uint8Array {
  const b = Buffer.alloc(size);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(size - 8, 4);
  b.write('WEBP', 8, 'latin1');
  b.write(chunk, 12, 'latin1');
  if (chunk === 'VP8X') {
    b.writeUInt32LE(10, 16);
    b[20] = flags;
    b.writeUIntLE(width - 1, 24, 3);
    b.writeUIntLE(height - 1, 27, 3);
    if (flags & 0x20) b.write('ICCP', 30, 'latin1');
  } else if (chunk === 'VP8 ') {
    b.writeUInt32LE(size - 20, 16);
    b.set([0x10, 0x23, 0x00, 0x9d, 0x01, 0x2a], 20);
    b.writeUInt16LE(width, 26);
    b.writeUInt16LE(height, 28);
  } else {
    b.writeUInt32LE(size - 20, 16);
    b[20] = 0x2f;
    b.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 21);
  }
  return new Uint8Array(b);
}

/** Media links: off (every link null), as with no BUNNY_* settings. */
const urls = new MediaUrls(null);

describe('video and audio uploads', () => {
  const contract = new Contract('api-user.yaml');
  const bunny = new FakeStream();
  const zone = new FakeZone();
  const images = new BunnyImageStore(
    {
      name: 'test-zone',
      password: 'zone-password',
      host: 'uk-s3.storage.bunnycdn.com',
      region: 'uk',
    },
    zone.fetch,
  );
  let t: TestDatabase;
  let clerk: TestClerk;
  let migrator: Surreal;
  let admin: Surreal;
  let app: INestApplication;
  let url: string;
  let keySeq = 0;
  const key = () => `upload-key-${++keySeq}-${'x'.repeat(16)}`;

  async function call(
    method: string,
    path: string,
    who: string,
    {
      body,
      headers = {},
      claims,
    }: {
      body?: unknown;
      headers?: Record<string, string>;
      /** The sign-in's own claims, such as a staff role. */
      claims?: Record<string, unknown>;
    } = {},
  ) {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${clerk.token(`user_${who}`, claims)}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(await contract.check(method, res), `${method} ${path}`).toEqual([]);
    const text = await res.text();
    return {
      status: res.status,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (text ? JSON.parse(text) : undefined) as any,
    };
  }
  async function person(who: string) {
    await createPeople(t, { [who]: `user_${who}` });
    await agreeAll(await t.person(`user_${who}`));
    await run(
      await t.service('api_admin'),
      `UPSERT theme:healing SET name = 'Healing', category = themeCategory:other`,
    );
  }
  const draft = async (who: string, format: 'video' | 'audio' = 'video') => {
    const res = await call('POST', '/v1/stories', who, {
      body: { title: 'My story', primaryFormat: format, themeIds: ['healing'] },
      headers: { 'idempotency-key': key() },
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const FILE = {
    format: 'video',
    contentType: 'video/mp4',
    fileSizeBytes: 2_000_000,
    durationSeconds: 30,
  };
  const upload = (
    who: string,
    id: string,
    version: number,
    body: object = FILE,
    idempotencyKey = key(),
  ) =>
    call('POST', `/v1/stories/${id}/upload-url`, who, {
      body,
      headers: {
        'if-match': `"${version}"`,
        'idempotency-key': idempotencyKey,
      },
    });
  const grants = async (who: string) =>
    rows(
      migrator,
      `SELECT VALUE record::id(id) FROM storyFile WHERE person = type::record('user', $who)`,
      { who },
    );
  const submit = (who: string, id: string, version: number) =>
    call('POST', `/v1/stories/${id}/submit`, who, {
      headers: { 'if-match': `"${version}"`, 'idempotency-key': key() },
    });
  const media = async (id: string) =>
    rows(
      migrator,
      // The story's video, through its pointer.
      `SELECT VALUE IF mediaFile != NONE {
         [{ format: mediaFile.format, bunnyVideoId: record::id(mediaFile) }] } ELSE { [] }
       FROM type::record('story', $id)`,
      { id },
    );
  const settings = (fields: Record<string, unknown>) =>
    run(
      admin,
      `UPDATE submissionSettings:current MERGE object::extend($fields, { changedBy: user:upadmin })`,
      { fields },
    );

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    migrator = await t.migrator();
    admin = await t.service('api_admin');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(withFaults(await t.service('api_user')))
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
      .useValue(bunny)
      .overrideProvider(BUNNY_STORAGE)
      .useValue(images)
      .overrideProvider(MediaUrls)
      .useValue(urls)
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    await createPeople(t, { upadmin: 'user_upadmin' });
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('signs each link with the database’s end: a video’s and an audio file’s at the moment a Moderator can first approve them, a picture’s 10 minutes after it was given out (REQ-MOD-088, REQ-MOD-089, REQ-MOD-161)', async () => {
    await person('qin');
    /** The row's times, in milliseconds. */
    const stored = async (key: string) => {
      const [row] = await rows<{ at: string; reviewableFrom: string }>(
        migrator,
        `SELECT <string> at AS at, <string> reviewableFrom AS reviewableFrom
         FROM ONLY type::record('storyFile', $key)`,
        { key },
      );
      return {
        at: Date.parse(row.at),
        reviewableFrom: Date.parse(row.reviewableFrom),
      };
    };
    const MIN = 60_000;
    for (const [format, file, minutes] of [
      ['video', FILE, 10 + 590],
      [
        'audio',
        {
          format: 'audio',
          contentType: 'audio/mpeg',
          fileSizeBytes: 2_000_000,
          durationSeconds: 30,
        },
        10 + 120,
      ],
    ] as const) {
      const id = await draft('qin', format);
      const res = await upload('qin', id, 1, file);
      expect(res.status).toBe(200);
      const row = await stored(res.body.headers.VideoId);
      const expires = Number(res.body.headers.AuthorizationExpire) * 1000;
      // Bunny's expiry is in whole seconds: the database's moment, rounded down.
      expect({ format, expires }).toEqual({
        format,
        expires: Math.floor(row.reviewableFrom / 1000) * 1000,
      });
      expect(Date.parse(res.body.expiresAt)).toBe(expires);
      expect(row.reviewableFrom - row.at).toBe(minutes * MIN);
    }
    const id = await draft('qin', 'audio');
    const picture = await upload('qin', id, 1, {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 900,
      height: 1200,
      expectedImage: null,
    });
    expect(picture.status).toBe(200);
    const row = await stored(picture.body.path);
    const link = new URL(picture.body.uploadUrl);
    const amz = link.searchParams.get('X-Amz-Date') ?? '';
    const signedAt = Date.parse(
      `${amz.slice(0, 4)}-${amz.slice(4, 6)}-${amz.slice(6, 11)}:${amz.slice(11, 13)}:${amz.slice(13)}`,
    );
    const ends =
      signedAt + Number(link.searchParams.get('X-Amz-Expires')) * 1000;
    // Never past the database's 10 minutes, and short of them by less than the signing took.
    expect(ends).toBeLessThanOrEqual(row.at + 10 * MIN);
    expect(ends).toBeGreaterThan(row.at + 10 * MIN - 5_000);
    expect(Date.parse(picture.body.expiresAt)).toBe(ends);
    // The picture may still be arriving for its 4 h 30 min after that.
    expect(row.reviewableFrom - row.at).toBe((10 + 270) * MIN);
  });

  it('creates the video, puts it on the draft and signs a link for that video only (REQ-SHR-050, REQ-SHR-119)', async () => {
    await person('ann');
    const id = await draft('ann');
    const res = await upload('ann', id, 1);
    expect(res.status).toBe(200);
    const videoId = res.body.headers.VideoId;
    expect(res.body).toEqual({
      id,
      version: 2,
      provider: 'bunny_tus',
      uploadUrl: 'https://video.bunnycdn.com/tusupload',
      method: 'POST',
      headers: {
        AuthorizationSignature: tusSignature(
          '42',
          'library-key',
          Number(res.body.headers.AuthorizationExpire),
          videoId,
        ),
        AuthorizationExpire: expect.stringMatching(/^\d+$/),
        VideoId: videoId,
        LibraryId: '42',
      },
      expiresAt: expect.any(String),
    });
    // Titled with the story id only, and on the draft.
    expect(bunny.videos.get(videoId)?.title).toBe(id);
    expect(await media(id)).toEqual([
      [{ format: 'video', bunnyVideoId: videoId }],
    ]);
    // The new version works for the next edit.
    const edited = await call('PATCH', `/v1/stories/${id}`, 'ann', {
      body: { body: 'Twenty years of searching' },
      headers: {
        'if-match': '"2"',
        'content-type': 'application/merge-patch+json',
      },
    });
    expect(edited.body).toEqual({ id, version: 3 });

    // Submit asks that the file has arrived (409), then goes through with that video.
    const early = await submit('ann', id, 3);
    expect([early.status, early.body.code]).toEqual([
      409,
      'media_not_uploaded',
    ]);
    // An unknown status counts as not uploaded (fail closed).
    Object.assign(bunny.videos.get(videoId) ?? {}, { status: 99, length: 30 });
    expect((await submit('ann', id, 3)).body.code).toBe('media_not_uploaded');
    bunny.arrived(videoId);
    const sent = await submit('ann', id, 3);
    expect(sent.status).toBe(200);
    expect(
      await rows(
        migrator,
        `SELECT currentStatus.status AS status, record::id(mediaFile) AS v FROM type::record('story', $id)`,
        {
          id,
        },
      ),
    ).toEqual([{ status: 'pending', v: videoId }]);
  });

  it('a story is sent as soon as its file has arrived, before Bunny has read it (REQ-SHR-014)', async () => {
    for (const [who, format, status] of [
      ['wai', 'video', 1],
      ['wan', 'video', 2],
      ['wap', 'audio', 1],
      ['war', 'audio', 2],
    ] as const) {
      await person(who);
      const id = await draft(who, format);
      const file =
        format === 'video'
          ? FILE
          : { ...FILE, format, contentType: 'audio/mpeg' };
      const granted = await upload(who, id, 1, file);
      expect(granted.status).toBe(200);
      Object.assign(bunny.videos.get(granted.body.headers.VideoId) ?? {}, {
        status,
        length: 0,
      });
      const sent = await submit(who, id, granted.body.version);
      expect([who, sent.status]).toEqual([who, 200]);
      const mine = await call('GET', `/v1/account/stories/${id}`, who);
      expect(mine.body).toMatchObject({
        status: 'pending',
        unusableFile: null,
        unusableReason: null,
      });
    }
  });

  it('a file found too long after it was sent can’t be sent again, even before Bunny is asked its length; a new one can (REQ-SHR-181, REQ-MOD-164)', async () => {
    await person('lon');
    const id = await draft('lon');
    const first = await upload('lon', id, 1);
    const videoId = first.body.headers.VideoId as string;
    Object.assign(bunny.videos.get(videoId) ?? {}, { status: 1, length: 0 });
    expect((await submit('lon', id, first.body.version)).status).toBe(200);
    // The result writer's write, once Bunny has read it.
    await rows(
      migrator,
      `UPDATE type::record('storyFile', $videoId)
         SET processing = 'ready', lengthSeconds = 1200, checkedAt = time::now()`,
      { videoId },
    );
    const back = await call('GET', `/v1/account/stories/${id}`, 'lon');
    expect(back.body).toMatchObject({
      status: 'editing',
      mediaProblem: 'unusable',
      unusableFile: 'recording',
      unusableReason: 'too_long',
    });
    const again = await submit('lon', id, back.body.version);
    expect([again.status, again.body.code]).toEqual([409, 'media_over_limit']);
    const second = await upload('lon', id, back.body.version);
    expect(second.status).toBe(200);
    bunny.arrived(second.body.headers.VideoId);
    expect((await submit('lon', id, second.body.version)).status).toBe(200);
  });

  for (const [format, contentType, declared, who] of [
    ['video', 'video/mp4', 'videoMaxBytes', 'bgv'],
    ['audio', 'audio/mpeg', 'audioMaxBytes', 'bga'],
  ] as const) {
    it(`a ${format} file found too big after it was sent can’t be sent again, whatever Bunny says of it then; a new one can (REQ-SHR-181, REQ-MOD-180, REQ-MOD-183)`, async () => {
      await person(who);
      const max = (await call('GET', '/v1/account/limits', who)).body.uploads[
        declared
      ] as number;
      const file = { ...FILE, format, contentType };
      const id = await draft(who, format);
      const first = (await upload(who, id, 1, file)).body;
      const videoId = first.headers.VideoId as string;
      bunny.arrived(videoId);
      expect((await submit(who, id, first.version)).status).toBe(200);
      // The result writer's write, with the size Bunny measured by then.
      await rows(
        migrator,
        `UPDATE type::record('storyFile', $videoId) SET processing = 'ready', lengthSeconds = 30,
           realSizeBytes = $bytes, checkedAt = time::now()`,
        { videoId, bytes: max + 1 },
      );
      const back = await call('GET', `/v1/account/stories/${id}`, who);
      expect(back.body).toMatchObject({
        status: 'editing',
        mediaProblem: 'unusable',
        unusableFile: 'recording',
        unusableReason: 'too_big',
      });
      const again = await submit(who, id, back.body.version);
      expect([again.status, again.body.code, again.body.detail]).toEqual([
        409,
        'media_over_limit',
        `Your ${format} is bigger than we can take now. Please upload a smaller one, then submit your story.`,
      ]);
      const second = (await upload(who, id, back.body.version, file)).body;
      bunny.arrived(second.headers.VideoId);
      expect((await submit(who, id, second.version)).status).toBe(200);
    });
  }

  for (const [reason, format, found, unusableFile] of [
    ['too_long', 'video', 'lengthSeconds = 1200', 'recording'],
    ['too_big', 'audio', 'realSizeBytes = 99999999999', 'recording'],
    ['unreadable', 'video', 'lengthSeconds = NONE', 'recording'],
    ['unreadable', 'audio', 'lengthSeconds = NONE', 'picture'],
  ] as const) {
    it(`a rejected story whose ${format} story’s ${unusableFile} was found ${reason}, then sent back by a moderator, says why beside their note until a new file is in (REQ-PRO-042)`, async () => {
      const who = `mb${reason.length}${format[0]}${unusableFile[0]}`;
      await person(who);
      const file = {
        ...FILE,
        format,
        contentType: format === 'audio' ? 'audio/mpeg' : 'video/mp4',
      };
      const id = await draft(who, format);
      const first = (await upload(who, id, 1, file)).body;
      const videoId = first.headers.VideoId as string;
      bunny.arrived(videoId);
      expect((await submit(who, id, first.version)).status).toBe(200);
      const moderate = (action: string) =>
        run(
          admin,
          `CREATE storyStatusLog CONTENT { story: type::record('story', $id), action: $action, by: user:upadmin, staffEmail: 'upadmin@heisreal.today', comment: 'A little more' };`,
          { id, action },
        );
      await moderate('rejected');
      if (unusableFile === 'picture') {
        // Its picture video, made with a picture, is the file that failed.
        const made = randomUUID();
        await rows(
          migrator,
          `LET $from = type::record('storyFile', $videoId);
           LET $picture = (CREATE ONLY type::record('storyFile', $pic) CONTENT {
             story: $from.story, person: $from.person, format: 'image', contentType: 'image/webp',
             sizeBytes: 40000, storyVersion: 1, width: 1200, height: 900 }).id;
           CREATE type::record('storyFile', $made) CONTENT {
             story: $from.story, person: $from.person, format: 'audio', contentType: 'video/mp4',
             sizeBytes: 600000, storyVersion: 1, renderOf: $from, thumbnailOf: $picture };
           UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $made);
           UPDATE type::record('storyFile', $made) SET processing = 'failed', checkedAt = time::now()`,
          {
            id,
            videoId,
            made,
            pic: `stories/${id}/${randomUUID().replace(/-/g, '')}.webp`,
          },
        );
      } else {
        await rows(
          migrator,
          `UPDATE type::record('storyFile', $videoId) SET processing = 'failed', ${found},
             checkedAt = time::now()`,
          { videoId },
        );
      }
      const read = async () =>
        (await call('GET', `/v1/account/stories/${id}`, who)).body;
      expect(await read()).toMatchObject({
        status: 'rejected',
        unusableFile: null,
        unusableReason: null,
      });
      await moderate('changesRequested');
      const back = await read();
      expect(back).toMatchObject({
        status: 'editing',
        rejectionFeedback: 'A little more',
        mediaProblem: 'unusable',
        unusableFile,
        unusableReason: reason,
      });
      expect((await upload(who, id, back.version, file)).status).toBe(200);
      expect(await read()).toMatchObject({
        rejectionFeedback: 'A little more',
        mediaProblem: null,
        unusableFile: null,
        unusableReason: null,
      });
    });
  }

  it('a file both too big and too long is refused as too big (REQ-MOD-184)', async () => {
    await person('bth');
    const id = await draft('bth');
    const { headers, version } = (await upload('bth', id, 1)).body;
    bunny.arrived(headers.VideoId, 901, 4_294_967_297);
    expect((await submit('bth', id, version)).body.detail).toContain('bigger');
  });

  describe('an audio story that already has its picture video', () => {
    const MAX = 524_288_000;
    const BIGGER =
      'Your audio is bigger than we can take now. Please upload a smaller one, then submit your story.';
    const AUDIO = {
      format: 'audio',
      contentType: 'audio/mpeg',
      fileSizeBytes: 3_000_000,
      durationSeconds: 60,
    };
    const versionOf = async (story: string) =>
      (
        await rows<number>(
          migrator,
          `SELECT VALUE version FROM type::record('story', $story)`,
          { story },
        )
      )[0];
    const send = async (who: string, story: string) => {
      const res = await submit(who, story, await versionOf(story));
      return [res.status, res.body.code, res.body.detail];
    };
    /** A picture video made of `from` and put in its place, `saved` its recording's saved size. */
    const make = async (story: string, from: string, saved?: number) => {
      const made = randomUUID();
      await rows(
        migrator,
        `LET $from = type::record('storyFile', $source);
         CREATE type::record('storyFile', $made) CONTENT {
           story: $from.story, person: $from.person, format: 'audio', contentType: 'video/mp4',
           sizeBytes: 600000000, storyVersion: 1, lengthSeconds: 60, renderOf: $from,
           realSizeBytes: $saved };
         UPDATE type::record('story', $story) SET mediaFile = type::record('storyFile', $made)`,
        { made, story, source: from, saved },
      );
      bunny.videos.set(made, {
        status: 4,
        length: 60,
        mp4Height: null,
        thumbnailFileName: 'thumbnail.jpg',
        title: story,
        bytes: 600_000_000,
      });
      return made;
    };
    /** A draft whose recording really holds `bytes`; `saved`: what its check saved, if anything. */
    const recorded = async (who: string, bytes: number, saved?: number) => {
      const id = await draft(who, 'audio');
      const sound = await upload(who, id, 1, AUDIO);
      const recording = sound.body.headers.VideoId as string;
      bunny.arrived(recording, 60, bytes);
      await rows(
        migrator,
        `UPDATE type::record('storyFile', $recording) SET lengthSeconds = 60, realSizeBytes = $saved`,
        { recording, saved },
      );
      return { id, recording };
    };
    /** Someone who may send enough stories for a test's cases. */
    const sender = async (who: string) => {
      await person(who);
      await rows(
        migrator,
        `UPSERT type::record('submitterLimits', $who) SET user = type::record('user', $who),
           submissionsPer7Days = 100, uploadsPer7Days = 100, uploadRequestsPerHour = 100,
           openDraftsMax = 100`,
        { who },
      );
    };
    const deleteRow = (video: string) =>
      rows(migrator, `DELETE type::record('storyFile', $video)`, { video });

    it('made while the story is a draft: judged by the size saved for its recording, never the picture video’s own, without asking Bunny (REQ-SHR-203)', async () => {
      await sender('pva');
      for (const [saved, expected] of [
        [MAX, [200, undefined, undefined]],
        [MAX + 1, [409, 'media_over_limit', BIGGER]],
      ] as const) {
        // Its own check not answered yet: the recording's row has the size.
        const fresh = await recorded('pva', saved, saved);
        const unchecked = await make(fresh.id, fresh.recording);
        expect(await send('pva', fresh.id)).toEqual(expected);
        // Answered, and the recording cleaned up since.
        const later = await recorded('pva', saved, saved);
        const checked = await make(later.id, later.recording, saved);
        await deleteRow(later.recording);
        bunny.videos.delete(later.recording);
        expect(await send('pva', later.id)).toEqual(expected);
        for (const id of [
          fresh.recording,
          unchecked,
          later.recording,
          checked,
        ]) {
          expect(bunny.sizeAsked).not.toContain(id);
        }
      }
    });

    it('sent again after an edit, against the limit in force then (REQ-SHR-203, REQ-SHR-042)', async () => {
      await sender('pvb');
      const { id, recording } = await recorded('pvb', 9_000_000, 9_000_000);
      await make(id, recording, 9_000_000);
      expect((await send('pvb', id))[0]).toBe(200);
      const edited = await call('POST', `/v1/stories/${id}/edit`, 'pvb', {
        headers: {
          'if-match': `"${await versionOf(id)}"`,
          'idempotency-key': key(),
        },
      });
      expect(edited.status).toBe(200);
      await deleteRow(recording);
      await settings({ audioMaxBytes: 8_999_999 });
      try {
        expect(await send('pvb', id)).toEqual([
          409,
          'media_over_limit',
          BIGGER,
        ]);
      } finally {
        await settings({ audioMaxBytes: MAX });
      }
      expect((await send('pvb', id))[0]).toBe(200);
    });

    it('made again for a changed picture: still judged by the recording (REQ-SHR-203)', async () => {
      await sender('pvc');
      for (const [saved, status] of [
        [MAX, 200],
        [MAX + 1, 409],
      ] as const) {
        const { id, recording } = await recorded('pvc', saved, saved);
        const first = await make(id, recording, saved);
        await deleteRow(recording);
        await make(id, first);
        expect((await send('pvc', id))[0]).toBe(status);
      }
    });

    it('with no size saved for its recording, Bunny is asked the recording’s, through an earlier picture video too (REQ-SHR-203, REQ-SHR-202)', async () => {
      await sender('pvd');
      for (const again of [false, true]) {
        for (const [bytes, expected] of [
          [MAX, [200, undefined, undefined]],
          [MAX + 1, [409, 'media_over_limit', BIGGER]],
        ] as const) {
          const { id, recording } = await recorded('pvd', bytes);
          const made = await make(id, recording);
          if (again) await make(id, made);
          expect(await send('pvd', id)).toEqual(expected);
          expect(bunny.sizeAsked).toContain(recording);
          expect(bunny.sizeAsked).not.toContain(made);
        }
      }
      const { id, recording } = await recorded('pvd', 1000);
      await make(id, recording);
      bunny.sizeAnswers = [null, null, null];
      expect((await send('pvd', id)).slice(0, 2)).toEqual([
        503,
        'uploads_unavailable',
      ]);
    });

    it('with no size saved and the recording gone, the person is asked to upload it again, which then works (REQ-SHR-203)', async () => {
      await sender('pve');
      for (const gone of ['at Bunny', 'its row'] as const) {
        const { id, recording } = await recorded('pve', 1000);
        await make(id, recording);
        if (gone === 'at Bunny') bunny.videos.delete(recording);
        else await deleteRow(recording);
        expect(await send('pve', id)).toEqual([
          409,
          'media_failed',
          'We couldn’t read that audio file. Please upload it again, or try another file.',
        ]);
        const fresh = await upload('pve', id, await versionOf(id), AUDIO);
        bunny.arrived(fresh.body.headers.VideoId);
        expect((await send('pve', id))[0]).toBe(200);
      }
    });
  });

  it('a new file replaces the draft’s video and deletes the old one at once; a resume re-signs the same one (REQ-SHR-051)', async () => {
    await person('bob');
    const id = await draft('bob');
    const first = (await upload('bob', id, 1)).body.headers.VideoId;
    const second = await upload('bob', id, 2);
    expect(second.body.version).toBe(3);
    const secondId = second.body.headers.VideoId;
    expect(secondId).not.toBe(first);
    expect(bunny.deleted).toContain(first);
    expect(bunny.videos.has(first)).toBe(false);
    expect(await media(id)).toEqual([
      [{ format: 'video', bunnyVideoId: secondId }],
    ]);

    // Carrying on (after a reload, or once the link expired): the same video, nothing new.
    const count = bunny.videos.size;
    const resumed = await upload('bob', id, 3, { ...FILE, resume: true });
    expect(resumed.status).toBe(200);
    expect([resumed.body.version, resumed.body.headers.VideoId]).toEqual([
      3,
      secondId,
    ]);
    expect(bunny.videos.size).toBe(count);
    // Once the file has arrived there's nothing to resume.
    bunny.arrived(secondId);
    const done = await upload('bob', id, 3, { ...FILE, resume: true });
    expect([done.status, done.body.code]).toEqual([409, 'nothing_to_resume']);
  });

  it('a new video takes the thumbnail off in the same write and detaches its row; a resume keeps it (thumbnail crop TC-9; REQ-SHR-092, REQ-SHR-093)', async () => {
    await person('tia');
    const id = await draft('tia');
    const first = (await upload('tia', id, 1)).body.headers.VideoId;
    const thumb = await upload('tia', id, 2, {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 1280,
      height: 720,
      expectedImage: null,
    });
    expect(thumb.status).toBe(200);
    const path = thumb.body.path as string;
    const picture = async () => {
      const [row] = await rows(
        migrator,
        `SELECT version, image, record::id(mediaFile) AS video,
           (SELECT VALUE detachedAt FROM ONLY type::record('storyFile', $path)) AS detachedAt
         FROM type::record('story', $id)`,
        { id, path },
      );
      return row as {
        version: number;
        image?: unknown;
        video: string;
        detachedAt?: unknown;
      };
    };
    expect(await picture()).toMatchObject({ version: 3, video: first });
    expect((await picture()).detachedAt).toBeUndefined();

    // Carrying on with the same video writes nothing: the thumbnail stays.
    const resumed = await upload('tia', id, 3, { ...FILE, resume: true });
    expect([resumed.status, resumed.body.version]).toEqual([200, 3]);
    const kept = await picture();
    expect(kept.image).toEqual({ file: expect.anything() });
    expect(kept.detachedAt).toBeUndefined();

    // A new video: one write, one version step, the video on and the thumbnail off together.
    const next = await upload('tia', id, 3);
    expect([next.status, next.body.version]).toEqual([200, 4]);
    const after = await picture();
    expect(after).toMatchObject({
      version: 4,
      video: next.body.headers.VideoId,
    });
    expect(after.image).toBeUndefined();
    expect(after.detachedAt).toBeDefined();
    expect(
      (await call('GET', `/v1/account/stories/${id}`, 'tia')).body.image,
    ).toBeNull();
  });

  it('processing the draft’s video steps its version, so the owner’s conditional GET sees the new media state (Codex, #188 review)', async () => {
    await person('pru');
    const id = await draft('pru');
    expect((await upload('pru', id, 1)).status).toBe(200);
    const read = (etag: string) =>
      call('GET', `/v1/account/stories/${id}`, 'pru', {
        headers: { 'if-none-match': etag },
      });
    expect((await read('"2"')).status).toBe(304);

    // Workflow's processing result writes only the file's row; the story the owner
    // reads (its media state) has changed, so its version steps in the same write.
    await processed(await t.service('workflow'), id, { durationSeconds: 42 });
    const after = await read('"2"');
    expect(after.status).toBe(200);
    expect(after.body.version).toBe(3);
    expect(after.body.media).toEqual([
      expect.objectContaining({
        format: 'video',
        processing: 'ready',
        durationSeconds: 42,
        width: 1080,
        height: 1920,
      }),
    ]);
    expect((await read('"3"')).status).toBe(304);
    // A resume signs a link again without changing what the owner sees: no new version.
    const resumed = await upload('pru', id, 3, { ...FILE, resume: true });
    expect([resumed.status, resumed.body.version]).toEqual([200, 3]);
  });

  it('checks the file and the person’s limits before creating anything at Bunny (REQ-SHR-058, REQ-SHR-059, REQ-SHR-123, REQ-SHR-137)', async () => {
    await person('cat');
    const id = await draft('cat');
    const before = bunny.videos.size;
    const big = await upload('cat', id, 1, {
      ...FILE,
      fileSizeBytes: 4294967297,
    });
    expect([big.status, big.body.errors]).toEqual([
      400,
      [{ pointer: '/fileSizeBytes', message: 'at most 4294967296 bytes' }],
    ]);
    const long = await upload('cat', id, 1, { ...FILE, durationSeconds: 901 });
    expect(long.body.errors).toEqual([
      { pointer: '/durationSeconds', message: 'at most 900 seconds' },
    ]);
    const type = await upload('cat', id, 1, {
      ...FILE,
      contentType: 'image/png',
    });
    expect(type.body.errors).toEqual([
      { pointer: '/contentType', message: 'an MP4, MOV or WebM file' },
    ]);
    const format = await upload('cat', id, 1, {
      ...FILE,
      format: 'audio',
      contentType: 'audio/mpeg',
    });
    expect(format.body.errors).toEqual([
      { pointer: '/format', message: 'this is a video story' },
    ]);
    expect((await upload('cat', id, 7)).status).toBe(412);
    expect(bunny.videos.size).toBe(before);

    try {
      await settings({ uploadRequestsPerHour: 1 });
      expect((await upload('cat', id, 1)).status).toBe(200);
      const again = await upload('cat', id, 2);
      expect([again.status, again.body.code]).toEqual([
        409,
        'upload_limit_reached',
      ]);
      expect(Date.parse(again.body.availableAt)).toBeGreaterThan(Date.now());
      expect(bunny.videos.size).toBe(before + 1);
      const limits = (await call('GET', '/v1/account/limits', 'cat')).body;
      expect(limits.uploads).toMatchObject({
        perHour: 1,
        usedIn7Days: 1,
        nextAvailableAt: again.body.availableAt,
      });
    } finally {
      await settings({ uploadRequestsPerHour: 10 });
    }
  });

  it('an Admin has no hourly or weekly upload limit, by their verified sign-in alone, and has them again without the role (REQ-SHR-190)', async () => {
    await person('una');
    const staff = (role: string, email = 'una@heisreal.today') => ({
      role,
      email,
      email_verified: true,
    });
    const ADMIN = staff('Admin');
    const ask = (
      id: string,
      version: number,
      claims: Record<string, unknown> | undefined,
      {
        body = FILE,
        query = '',
        headers = {},
      }: {
        body?: object;
        query?: string;
        headers?: Record<string, string>;
      } = {},
    ) =>
      call('POST', `/v1/stories/${id}/upload-url${query}`, 'una', {
        body,
        claims,
        headers: {
          'if-match': `"${version}"`,
          'idempotency-key': key(),
          ...headers,
        },
      });
    const limits = async (claims?: Record<string, unknown>, query = '') =>
      (await call('GET', `/v1/account/limits${query}`, 'una', { claims })).body
        .uploads;
    const id = await draft('una');
    const written = await draft('una', 'audio');
    try {
      await settings({ uploadRequestsPerHour: 1, uploadsPer7Days: 1 });
      for (const version of [1, 2, 3]) {
        expect((await ask(id, version, ADMIN)).status).toBe(200);
      }
      const picture = await ask(written, 1, ADMIN, {
        body: {
          format: 'image',
          contentType: 'image/webp',
          fileSizeBytes: 40_000,
          width: 900,
          height: 1200,
          expectedImage: null,
        },
      });
      expect(picture.status).toBe(200);
      expect(await limits(ADMIN)).toMatchObject({
        perHour: null,
        per7Days: null,
        usedIn7Days: 3,
        nextAvailableAt: null,
        // Size and length stay everyone's.
        videoMaxBytes: 4294967296,
        maxDurationSeconds: 900,
      });
      const big = await ask(id, 4, ADMIN, {
        body: { ...FILE, fileSizeBytes: 4294967297 },
      });
      expect(big.status).toBe(400);

      // The same person without the role: a User, a Moderator, or an Admin role that doesn't
      // count (REQ-ACC-015).
      const before = bunny.videos.size;
      for (const claims of [
        undefined,
        staff('Moderator'),
        staff('Admin', 'una@example.org'),
      ]) {
        const refused = await ask(id, 4, claims);
        expect([refused.status, refused.body.code]).toEqual([
          409,
          'upload_limit_reached',
        ]);
        expect(await limits(claims)).toMatchObject({
          perHour: 1,
          per7Days: 1,
          nextAvailableAt: refused.body.availableAt,
        });
      }
      // A role the request itself names is not one.
      const said = '?role=Admin&uploaderIsAdmin=true';
      const headers = { role: 'Admin', 'x-role': 'Admin' };
      expect(
        (await ask(id, 4, undefined, { query: said, headers })).status,
      ).toBe(409);
      for (const extra of [{ role: 'Admin' }, { uploaderIsAdmin: true }]) {
        const res = await ask(id, 4, undefined, {
          body: { ...FILE, ...extra },
        });
        expect([400, 409]).toContain(res.status);
      }
      expect((await limits(undefined, said)).perHour).toBe(1);
      expect(bunny.videos.size).toBe(before);
      expect(await grants('una')).toHaveLength(4);

      // The same key across a role change: refused without the role, it starts the upload with it,
      // and a retry once the role is gone gets that same upload, counted once.
      const again = { headers: { 'idempotency-key': key() } };
      expect((await ask(id, 4, undefined, again)).status).toBe(409);
      const started = await ask(id, 4, ADMIN, again);
      const replayed = await ask(id, 4, undefined, again);
      expect([started.status, replayed.status]).toEqual([200, 200]);
      expect(replayed.body.headers.VideoId).toBe(started.body.headers.VideoId);
      expect(await grants('una')).toHaveLength(5);
    } finally {
      await settings({ uploadRequestsPerHour: 10, uploadsPer7Days: 5 });
    }
  });

  it('submit checks the file against the limits in force now, and that Bunny could read it (REQ-SHR-042, REQ-SHR-181)', async () => {
    await person('dan');
    const id = await draft('dan', 'audio');
    const res = await upload('dan', id, 1, {
      format: 'audio',
      contentType: 'audio/mpeg',
      fileSizeBytes: 3_000_000,
      durationSeconds: 120,
    });
    const videoId = res.body.headers.VideoId;
    bunny.arrived(videoId, 120);
    try {
      // An admin lowers the length limit after the upload: "new rules apply to everyone".
      await settings({ mediaMaxSeconds: 60 });
      const over = await submit('dan', id, 2);
      expect([over.status, over.body.code]).toEqual([409, 'media_over_limit']);
    } finally {
      await settings({ mediaMaxSeconds: 900 });
    }
    // Bunny couldn't encode it.
    Object.assign(bunny.videos.get(videoId) ?? {}, { status: 5 });
    const failed = await submit('dan', id, 2);
    expect([failed.status, failed.body.code]).toEqual([409, 'media_failed']);
    bunny.arrived(videoId, 120);
    expect((await submit('dan', id, 2)).status).toBe(200);
  });

  for (const [format, contentType, declared, who] of [
    ['video', 'video/mp4', 'videoMaxBytes', 'siv'],
    ['audio', 'audio/mpeg', 'audioMaxBytes', 'sia'],
  ] as const) {
    it(`submit checks the real size of ${format === 'video' ? 'a video' : 'an audio'} story’s file, whatever was declared: over the limit it is refused and stays a draft, at the limit it is sent (REQ-SHR-201, REQ-SHR-042)`, async () => {
      await person(who);
      const limits = (await call('GET', '/v1/account/limits', who)).body;
      const max = limits.uploads[declared] as number;
      const id = await draft(who, format);
      const file = { ...FILE, format, contentType };
      const { headers, version } = (await upload(who, id, 1, file)).body;
      bunny.arrived(headers.VideoId, 30, max + 1);
      const over = await submit(who, id, version);
      expect([over.status, over.body.code, over.body.detail]).toEqual([
        409,
        'media_over_limit',
        `Your ${format} is bigger than we can take now. Please upload a smaller one, then submit your story.`,
      ]);
      const kept = await call('GET', `/v1/account/stories/${id}`, who);
      expect(kept.body).toMatchObject({ status: 'editing', submittedAt: null });

      // Exactly the limit, declared and real, and Bunny hasn't read it yet.
      const exact = { ...file, fileSizeBytes: max };
      const second = (await upload(who, id, version, exact)).body;
      bunny.arrived(second.headers.VideoId, 0, max);
      Object.assign(bunny.videos.get(second.headers.VideoId) ?? {}, {
        status: 2,
      });
      expect((await submit(who, id, second.version)).status).toBe(200);
    });
  }

  it('a file known to be too long is refused as that, even when Bunny gives no size (REQ-SHR-181)', async () => {
    await person('sin');
    const id = await draft('sin');
    const { headers, version } = (await upload('sin', id, 1)).body;
    bunny.arrived(headers.VideoId, 901);
    bunny.sizeAnswers = [null, null, null];
    const res = await submit('sin', id, version);
    bunny.sizeAnswers = [];
    expect([res.status, res.body.code]).toEqual([409, 'media_over_limit']);
    expect(res.body.detail).toContain('longer');
  });

  it('a limit lowered while Bunny is asked for the size holds for the declared size too (REQ-SHR-201)', async () => {
    await person('sil');
    const { videoMaxBytes } = (await call('GET', '/v1/account/limits', 'sil'))
      .body.uploads;
    const id = await draft('sil');
    const { headers, version } = (await upload('sil', id, 1)).body;
    bunny.arrived(headers.VideoId, 30, 1_000);
    bunny.whileAsked = () =>
      settings({ videoMaxBytes: FILE.fileSizeBytes - 1 });
    try {
      const res = await submit('sil', id, version);
      expect([res.status, res.body.code]).toEqual([409, 'media_over_limit']);
    } finally {
      bunny.whileAsked = undefined;
      await settings({ videoMaxBytes });
    }
  });

  it('submit asks for the real size again when an answer has none; after three without one nothing is sent, the story stays a draft and can be sent later (REQ-SHR-202, REQ-ERR-034)', async () => {
    await person('sir');
    const id = await draft('sir');
    const { headers, version } = (await upload('sir', id, 1)).body;
    bunny.arrived(headers.VideoId);
    const asked = () =>
      bunny.sizeAsked.filter((v) => v === headers.VideoId).length;

    bunny.sizeAnswers = [null, null, null];
    const waiting = await submit('sir', id, version);
    expect([waiting.status, waiting.body.code, waiting.body.detail]).toEqual([
      503,
      'uploads_unavailable',
      'We couldn’t check your video just now. Your story is saved; please try again.',
    ]);
    expect(asked()).toBe(3);
    const kept = await call('GET', `/v1/account/stories/${id}`, 'sir');
    expect(kept.body).toMatchObject({ status: 'editing', submittedAt: null });

    bunny.sizeAnswers = [null];
    expect((await submit('sir', id, version)).status).toBe(200);
    expect(asked()).toBe(5);
  });

  it('submit judges the person’s own upload by the longest length known, and an audio story’s picture video by its recording’s, its size too (REQ-SHR-187, REQ-SHR-201)', async () => {
    await person('len');
    const known = (videoId: string, seconds: number) =>
      rows(
        migrator,
        `UPDATE type::record('storyFile', $videoId) SET lengthSeconds = $seconds`,
        { videoId, seconds },
      );
    const versionOf = async (story: string) =>
      (
        await rows<number>(
          migrator,
          `SELECT VALUE version FROM type::record('story', $story)`,
          { story },
        )
      )[0];
    // A longer file sent through the same link after the first was read: Bunny says so now.
    const id = await draft('len');
    const first = await upload('len', id, 1);
    const videoId = first.body.headers.VideoId as string;
    await known(videoId, 60);
    bunny.arrived(videoId, 901);
    const over = await submit('len', id, await versionOf(id));
    expect([over.status, over.body.code]).toEqual([409, 'media_over_limit']);
    // Stored longer than Bunny says now, and than the page declared.
    await known(videoId, 901);
    bunny.arrived(videoId, 60);
    const stored = await submit('len', id, await versionOf(id));
    expect([stored.status, stored.body.code]).toEqual([
      409,
      'media_over_limit',
    ]);

    // The picture video in its recording's place, rounded up a second by Bunny and, with its
    // picture, bigger than an audio file may be (500 MiB).
    const audio = await draft('len', 'audio');
    const sound = await upload('len', audio, 1, {
      format: 'audio',
      contentType: 'audio/mpeg',
      fileSizeBytes: 524_288_000,
      durationSeconds: 900,
    });
    const recording = sound.body.headers.VideoId as string;
    await known(recording, 900);
    const made = randomUUID();
    await rows(
      migrator,
      `CREATE type::record('storyFile', $made) CONTENT {
         story: type::record('story', $audio), person: (SELECT VALUE submitter FROM ONLY type::record('story', $audio)),
         format: 'audio', contentType: 'video/mp4', sizeBytes: 600000000, storyVersion: 1, lengthSeconds: 901,
         renderOf: type::record('storyFile', $recording) };
       UPDATE type::record('story', $audio) SET mediaFile = type::record('storyFile', $made)`,
      { made, audio, recording },
    );
    bunny.videos.set(made, {
      ...bunny.videos.get(videoId)!,
      status: 4,
      length: 901,
      bytes: 600_000_000,
    });
    const sent = await submit('len', audio, await versionOf(audio));
    expect([sent.status, sent.body.code]).toEqual([200, undefined]);
  });

  it('an audio story takes an Ogg recording, as Firefox records one in the page (REQ-SHR-147)', async () => {
    await person('oli');
    const id = await draft('oli', 'audio');
    const res = await upload('oli', id, 1, {
      format: 'audio',
      contentType: 'audio/ogg',
      fileSizeBytes: 900_000,
      durationSeconds: 61,
    });
    expect(res.status).toBe(200);
    expect(res.body.headers.VideoId).toEqual(expect.any(String));
  });

  it('an upload whose database answer is lost keeps its video, and a retry with the same key replays it without counting another (Codex #133, 1; REQ-SAV-003)', async () => {
    await person('fay');
    const id = await draft('fay');
    const k = key();
    fault.next = 'lost';
    const first = await upload('fay', id, 1, FILE, k);
    // The grant committed: api-user finds it by the key and answers as if nothing was lost.
    expect(first.status).toBe(200);
    const videoId = first.body.headers.VideoId;
    expect(first.body.version).toBe(2);
    expect(bunny.videos.has(videoId)).toBe(true);
    expect(bunny.deleted).not.toContain(videoId);
    expect(await media(id)).toEqual([
      [{ format: 'video', bunnyVideoId: videoId }],
    ]);

    // The browser never saw that answer either: its retry, same key, same version, replays it.
    const count = bunny.videos.size;
    const again = await upload('fay', id, 1, FILE, k);
    expect([
      again.status,
      again.body.version,
      again.body.headers.VideoId,
    ]).toEqual([200, 2, videoId]);
    expect(bunny.videos.size).toBe(count);
    expect(await grants('fay')).toEqual([videoId]);
    // Once the story is submitted, a replay signs no new link (nor once the file arrived).
    bunny.arrived(videoId);
    const done = await upload('fay', id, 1, FILE, k);
    expect([done.status, done.body.code]).toEqual([409, 'nothing_to_resume']);
    expect((await submit('fay', id, 2)).status).toBe(200);
    Object.assign(bunny.videos.get(videoId) ?? {}, { status: 0 });
    const submitted = await upload('fay', id, 1, FILE, k);
    expect([submitted.status, submitted.body.code]).toEqual([
      409,
      'story_locked',
    ]);
    // The same key for another file is refused, not replayed.
    const other = await upload('fay', id, 1, { ...FILE, fileSizeBytes: 9 }, k);
    expect([other.status, other.body.code]).toEqual([
      422,
      'idempotency_key_reused',
    ]);
  });

  it('a replay checks the file against the limits in force now, as a resume does (Codex #133 round 2)', async () => {
    await person('hal');
    const id = await draft('hal');
    const k = key();
    const first = await upload('hal', id, 1, FILE, k);
    expect(first.status).toBe(200);
    try {
      // An admin lowers the size limit after the upload started.
      await settings({ videoMaxBytes: 1_000_000 });
      const resume = await upload('hal', id, 2, { ...FILE, resume: true });
      expect([resume.status, resume.body.code]).toEqual([
        400,
        'validation_failed',
      ]);
      const replay = await upload('hal', id, 1, FILE, k);
      expect([replay.status, replay.body.code]).toEqual([
        400,
        'validation_failed',
      ]);
    } finally {
      await settings({ videoMaxBytes: 4_294_967_296 });
    }
    expect(await grants('hal')).toEqual([first.body.headers.VideoId]);
  });

  it('a grant that never reached the database is not guessed at: 503, the video kept, and the retry goes through once (Codex #133, 1; REQ-SAV-003)', async () => {
    await person('gus');
    const id = await draft('gus');
    const k = key();
    fault.next = 'unsent';
    const before = new Set(bunny.videos.keys());
    const first = await upload('gus', id, 1, FILE, k);
    expect([first.status, first.body.code]).toEqual([
      503,
      'upload_outcome_unknown',
    ]);
    // Its outcome was unknown, so its video stays (the sweep removes it if nothing names it).
    const made = [...bunny.videos.keys()].filter((v) => !before.has(v));
    expect(made).toHaveLength(1);
    expect(await grants('gus')).toEqual([]);

    const again = await upload('gus', id, 1, FILE, k);
    expect([again.status, again.body.version]).toEqual([200, 2]);
    expect(await grants('gus')).toEqual([again.body.headers.VideoId]);
  });

  it('a picture: api-user names its path in the story’s folder, puts it on the draft and presigns a PUT binding it; a retry replays the same path; the story says once its file arrived (REQ-SAV-001, REQ-SAV-003)', async () => {
    await person('pia');
    const created = await call('POST', '/v1/stories', 'pia', {
      body: { title: 'Words', primaryFormat: 'written', body: 'x'.repeat(250) },
      headers: { 'idempotency-key': key() },
    });
    const id = created.body.id as string;
    const PICTURE = {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 900,
      height: 1200,
      expectedImage: null,
    };
    // A picture has no description any more (Joel, 2026-11-14): one sent is refused.
    const described = await upload(
      'pia',
      id,
      1,
      { ...PICTURE, alt: 'A hill at dawn' },
      key(),
    );
    expect(described.status).toBe(400);
    expect(described.body.errors).toEqual([
      { pointer: '/alt', message: 'unknown field' },
    ]);
    const k = key();
    const res = await upload('pia', id, 1, PICTURE, k);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      version: 2,
      provider: 'bunny_s3',
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp', 'If-None-Match': '*' },
    });
    const link = new URL(res.body.uploadUrl);
    expect(link.pathname).toMatch(
      new RegExp(`^/test-zone/stories/${id}/[0-9a-f]{32}\\.webp$`),
    );
    expect(link.searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-length;content-type;host;if-none-match',
    );
    const path = link.pathname.slice('/test-zone/'.length);
    expect(res.body.path).toBe(path);
    const mine = async () =>
      (await call('GET', `/v1/account/stories/${id}`, 'pia')).body.image;
    expect(await mine()).toEqual({
      url: null,
      width: 900,
      height: 1200,
      path,
      uploaded: false,
    });
    // Not there yet: never a 304, since its arrival doesn't step the version.
    const unchanged = await call('GET', `/v1/account/stories/${id}`, 'pia', {
      headers: { 'if-none-match': '"2"' },
    });
    expect(unchanged.status).toBe(200);
    zone.files.set(path, webp({ width: 900, height: 1200 }));
    expect(await mine()).toMatchObject({ path, uploaded: true });
    // Once it's known to be there, reading the story doesn't ask the zone again.
    const asked = zone.asked;
    expect(await mine()).toMatchObject({ path, uploaded: true });
    expect(zone.asked).toBe(asked);
    // A lost answer's retry: the same path, nothing new counted.
    const again = await upload('pia', id, 1, PICTURE, k);
    expect(new URL(again.body.uploadUrl).pathname).toBe(link.pathname);
    expect(await grants('pia')).toEqual([path]);

    // Asked for while the page showed no picture (another tab added this one): refused at the
    // story's own version, nothing counted (Codex #140 round 3).
    const stale = await upload('pia', id, 2, PICTURE);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('image_changed');
    expect(await grants('pia')).toEqual([path]);

    // Pictures count per hour, never towards the weekly limit (Joel, 2026-10-30: only video and
    // audio files do): with one upload a week, the next picture is still allowed.
    try {
      await settings({ uploadsPer7Days: 1 });
      const next = await upload('pia', id, 2, {
        ...PICTURE,
        expectedImage: path,
      });
      expect(next.status).toBe(200);
      expect(await grants('pia')).toHaveLength(2);
      // And /share's "uploads left this week" doesn't count them either.
      const limits = (await call('GET', '/v1/account/limits', 'pia')).body;
      expect(limits.uploads).toMatchObject({
        per7Days: 1,
        usedIn7Days: 0,
        nextAvailableAt: null,
      });
    } finally {
      await settings({ uploadsPer7Days: 5 });
    }
  });

  it('submit reads the picture’s first 40 bytes: refuses one missing, incomplete, not the recorded WebP or with hidden extras, waits when the zone is down, and marks a good one checked (Joel, 2026-10-30, R3 = A; REQ-SAV-005, REQ-SHR-075, REQ-SHR-076, REQ-SHR-077, REQ-SHR-079)', async () => {
    await person('pam');
    const created = await call('POST', '/v1/stories', 'pam', {
      body: {
        title: 'Words',
        primaryFormat: 'written',
        body: 'x'.repeat(250),
        themeIds: ['healing'],
      },
      headers: { 'idempotency-key': key() },
    });
    const id = created.body.id as string;
    const granted = await upload('pam', id, 1, {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 1200,
      height: 900,
      expectedImage: null,
    });
    expect(granted.status).toBe(200);
    const path = granted.body.path as string;
    const checked = async () =>
      (
        await rows(
          migrator,
          `SELECT VALUE processing FROM ONLY type::record('storyFile', $path)`,
          { path },
        )
      )[0] ?? null;
    const status = async () =>
      (await call('GET', `/v1/account/stories/${id}`, 'pam')).body.status;

    const refusals: [string, Uint8Array | null][] = [
      ['never arrived', null],
      ['incomplete', webp().subarray(0, 20_000)],
      ['empty', new Uint8Array()],
      ['another size', webp({ size: 39_000 })],
      [
        'a header that disagrees with its size',
        (() => {
          const b = webp();
          new DataView(b.buffer).setUint32(4, 50_000, true);
          return b;
        })(),
      ],
      [
        'not a WebP (a PNG named .webp)',
        (() => {
          const b = new Uint8Array(40_000);
          b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
          return b;
        })(),
      ],
      ['another width and height', webp({ width: 900, height: 1200 })],
      ['location or camera data (EXIF)', webp({ flags: 0x20 | 0x08 })],
      ['XMP metadata', webp({ flags: 0x04 })],
      ['an animation', webp({ flags: 0x02 })],
    ];
    for (const [what, file] of refusals) {
      if (file) zone.files.set(path, file);
      else zone.files.delete(path);
      const refused = await submit('pam', id, 2);
      expect(refused.status, what).toBe(400);
      expect(refused.body, what).toMatchObject({
        code: 'image_not_uploaded',
        detail:
          'Your picture hasn’t finished uploading. Add it again, or remove it, then submit your story.',
      });
      expect(await checked(), what).toBeNull();
    }

    // The zone gives no clear answer: submit waits ("try again"), never a pass.
    zone.files.set(path, webp());
    zone.down = true;
    try {
      const waiting = await submit('pam', id, 2);
      expect(waiting.status).toBe(503);
      expect(waiting.body.code).toBe('uploads_unavailable');
    } finally {
      zone.down = false;
    }
    expect(await checked()).toBeNull();
    expect(await status()).toBe('editing');

    // A good picture: submitted at the version the page sent, and marked checked.
    const sent = await submit('pam', id, 2);
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({ id, version: 3 });
    expect(await checked()).toBe('ready');
    expect(await status()).toBe('pending');
  });

  /** A written story with a picture recorded at upload as `fileSizeBytes`, 1200 × 900. */
  async function pictureStory(who: string, fileSizeBytes = 40_000) {
    await person(who);
    const created = await call('POST', '/v1/stories', who, {
      body: {
        title: 'Words',
        primaryFormat: 'written',
        body: 'x'.repeat(250),
        themeIds: ['healing'],
      },
      headers: { 'idempotency-key': key() },
    });
    const id = created.body.id as string;
    const granted = await upload(who, id, 1, {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes,
      width: 1200,
      height: 900,
      expectedImage: null,
    });
    expect(granted.status).toBe(200);
    return { id, path: granted.body.path as string };
  }

  /** `file` with the little-endian 32-bit value at `at` set to `value`. */
  const patched = (file: Uint8Array, at: number, value: number) => {
    new DataView(file.buffer, file.byteOffset).setUint32(at, value, true);
    return file;
  };

  it('the largest picture file is the admin’s setting: a bigger picture is refused before anything is signed, and one added under a higher limit is refused at submit, as the zone stores it (Joel, 2026-11-20; REQ-SHR-063, REQ-SHR-078)', async () => {
    // RequestUpload: the PUT would bind exactly the size declared, so the size is checked here.
    try {
      await settings({ imageMaxBytes: 204_800 });
      await person('lex');
      const created = await call('POST', '/v1/stories', 'lex', {
        body: {
          title: 'Words',
          primaryFormat: 'written',
          body: 'x'.repeat(250),
        },
        headers: { 'idempotency-key': key() },
      });
      const big = await upload('lex', created.body.id as string, 1, {
        format: 'image',
        contentType: 'image/webp',
        fileSizeBytes: 204_801,
        width: 1200,
        height: 900,
        expectedImage: null,
      });
      expect(big.status).toBe(400);
      expect(big.body.errors).toEqual([
        { pointer: '/fileSizeBytes', message: 'at most 204800 bytes' },
      ]);
      expect(
        await rows(
          migrator,
          `SELECT VALUE id FROM storyFile WHERE story = type::record('story', $id)`,
          { id: created.body.id },
        ),
      ).toEqual([]);
    } finally {
      await settings({ imageMaxBytes: 3_145_728 });
    }

    // Submit: a picture of 300,000 bytes, arrived whole, then the limit lowered under it.
    const { id, path } = await pictureStory('lia', 300_000);
    zone.files.set(path, webp({ size: 300_000 }));
    try {
      await settings({ imageMaxBytes: 204_800 });
      const refused = await submit('lia', id, 2);
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({
        code: 'image_not_uploaded',
        detail:
          'Your picture is larger than we can take now. Add a smaller one, or remove it, then submit your story.',
      });
    } finally {
      await settings({ imageMaxBytes: 3_145_728 });
    }
    // Back under the limit, the same picture is sent.
    expect((await submit('lia', id, 2)).status).toBe(200);
  });

  it('a replayed picture request meets the largest picture file in force now: no fresh PUT for a picture over a lowered limit (Codex #253)', async () => {
    await person('rey');
    const created = await call('POST', '/v1/stories', 'rey', {
      body: { title: 'Words', primaryFormat: 'written', body: 'x'.repeat(250) },
      headers: { 'idempotency-key': key() },
    });
    const id = created.body.id as string;
    const PICTURE = {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 300_000,
      width: 1200,
      height: 900,
      expectedImage: null,
    };
    // Granted under the default; its PUT never finishes.
    const k = key();
    const first = await upload('rey', id, 1, PICTURE, k);
    expect(first.status).toBe(200);
    const path = first.body.path as string;
    try {
      await settings({ imageMaxBytes: 204_800 });
      const replayed = await upload('rey', id, 1, PICTURE, k);
      expect(replayed.status).toBe(400);
      expect(replayed.body).toMatchObject({
        code: 'validation_failed',
        detail: 'The picture can’t be used',
        errors: [
          { pointer: '/fileSizeBytes', message: 'at most 204800 bytes' },
        ],
      });
      expect(replayed.body.uploadUrl).toBeUndefined();
      // Nothing new was granted: the one row, still the story's picture.
      expect(await grants('rey')).toEqual([path]);
    } finally {
      await settings({ imageMaxBytes: 3_145_728 });
    }
    // Back under the limit, the same key replays the same path with a fresh link.
    const again = await upload('rey', id, 1, PICTURE, k);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ path, version: 2 });
    expect(again.body.uploadUrl).toEqual(expect.any(String));
  });

  it('a replayed picture request renews its row, so the moderators’ wait runs from the fresh link (Joel, 2026-11-07)', async () => {
    await person('ren');
    const created = await call('POST', '/v1/stories', 'ren', {
      body: { title: 'Words', primaryFormat: 'written', body: 'x'.repeat(250) },
      headers: { 'idempotency-key': key() },
    });
    const id = created.body.id as string;
    const PICTURE = {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 900,
      height: 1200,
      expectedImage: null,
    };
    const k = key();
    const first = await upload('ren', id, 1, PICTURE, k);
    expect(first.status).toBe(200);
    const path = first.body.path as string;
    const row = async () =>
      (
        await rows<{ at: Date; renewedAt?: Date }>(
          migrator,
          `SELECT at, renewedAt FROM type::record('storyFile', $path)`,
          { path },
        )
      )[0];
    expect((await row()).renewedAt).toBeUndefined();
    // The answer was lost; the retry (same key) signs the same path again for another 10 minutes.
    const again = await upload('ren', id, 1, PICTURE, k);
    expect(again.status).toBe(200);
    expect(again.body.path).toBe(path);
    const renewed = await row();
    expect(renewed.renewedAt).toBeDefined();
    expect(
      new Date(renewed.renewedAt as Date).getTime(),
    ).toBeGreaterThanOrEqual(new Date(renewed.at).getTime());
  });

  it('the picture check refuses a WebP whose chunks couldn’t be real: an odd RIFF size, a VP8X header not 10 bytes long, a VP8 or VP8L header too short to hold its size, a first chunk that runs past the end (Codex, #208 review)', async () => {
    const odd = await pictureStory('pod', 40_001);
    // 40,001 bytes as recorded and as stored, but a RIFF size (39,993) no RIFF file can have.
    zone.files.set(odd.path, webp({ size: 40_001 }));
    const refusedOdd = await submit('pod', odd.id, 2);
    expect(refusedOdd.status).toBe(400);
    expect(refusedOdd.body.code).toBe('image_not_uploaded');

    const { id, path } = await pictureStory('pyx');
    const refusals: [string, Uint8Array][] = [
      ['a VP8X header of 12 bytes', patched(webp(), 16, 12)],
      ['a VP8X header of 9 bytes', patched(webp(), 16, 9)],
      ['a VP8 header of 4 bytes', patched(webp({ chunk: 'VP8 ' }), 16, 4)],
      ['a VP8L header of 2 bytes', patched(webp({ chunk: 'VP8L' }), 16, 2)],
      [
        'a first chunk longer than the file',
        patched(webp({ chunk: 'VP8 ' }), 16, 40_000),
      ],
      [
        'an odd first chunk whose padding runs past the end',
        patched(webp({ chunk: 'VP8L' }), 16, 39_981),
      ],
    ];
    for (const [what, file] of refusals) {
      zone.files.set(path, file);
      const refused = await submit('pyx', id, 2);
      expect(refused.status, what).toBe(400);
      expect(refused.body.code, what).toBe('image_not_uploaded');
    }
    // An odd first chunk whose padding byte ends the file exactly is a real one.
    zone.files.set(path, patched(webp({ chunk: 'VP8L' }), 16, 39_979));
    expect((await submit('pyx', id, 2)).status).toBe(200);
  });

  it('the picture check never passes on a zone answer that contradicts itself or stops short: 503, the story still a draft; a 200 with the whole file is read to 40 bytes and passes (Codex, #208 review; REQ-SAV-005)', async () => {
    const { id, path } = await pictureStory('rho');
    zone.files.set(path, webp());
    const answer = (
      status: number,
      body: Uint8Array,
      headers: Record<string, string>,
    ) => new Response(body.slice(), { status, headers });
    const contradictions: [string, (file: Uint8Array) => Response][] = [
      [
        'a range not from byte 0',
        (f) =>
          answer(206, f.slice(1, 41), {
            'content-range': 'bytes 1-40/40000',
          }),
      ],
      [
        'a shorter range than asked',
        (f) =>
          answer(206, f.slice(0, 20), {
            'content-range': 'bytes 0-19/40000',
          }),
      ],
      [
        'a range past the file’s end',
        (f) =>
          answer(206, f.slice(0, 40), { 'content-range': 'bytes 0-39/30' }),
      ],
      [
        'no total size',
        (f) => answer(206, f.slice(0, 40), { 'content-range': 'bytes 0-39/*' }),
      ],
      [
        'a Content-Length that disagrees with the range',
        (f) =>
          answer(206, f.slice(0, 40), {
            'content-range': 'bytes 0-39/40000',
            'content-length': '30',
          }),
      ],
      [
        'fewer bytes than the range says',
        (f) =>
          answer(206, f.slice(0, 25), {
            'content-range': 'bytes 0-39/40000',
          }),
      ],
      [
        'more bytes than the range says',
        (f) =>
          answer(206, f.slice(0, 41), {
            'content-range': 'bytes 0-39/40000',
          }),
      ],
      [
        'more bytes than the range says, in a later chunk',
        (f) =>
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(f.slice(0, 40));
                c.enqueue(f.slice(40, 100));
                c.close();
              },
            }),
            { status: 206, headers: { 'content-range': 'bytes 0-39/40000' } },
          ),
      ],
      ['a 200 without a size', (f) => answer(200, f, {})],
      [
        'a 200 that stops short of its Content-Length',
        (f) => answer(200, f.slice(0, 20), { 'content-length': '40000' }),
      ],
      ['another status', () => new Response(null, { status: 302 })],
    ];
    try {
      for (const [what, reply] of contradictions) {
        zone.reply = reply;
        const waiting = await submit('rho', id, 2);
        expect(waiting.status, what).toBe(503);
        expect(waiting.body.code, what).toBe('uploads_unavailable');
      }
      expect(
        (await call('GET', `/v1/account/stories/${id}`, 'rho')).body.status,
      ).toBe('editing');
      // The range ignored: the whole file, its size in Content-Length.
      zone.reply = (f) =>
        answer(200, f, { 'content-length': String(f.length) });
      expect((await submit('rho', id, 2)).status).toBe(200);
    } finally {
      zone.reply = null;
    }
  });

  it('the picture check takes what browsers make: Chrome’s WebP with its colour profile and transparency, Firefox’s lossy one, and a lossless one (REQ-SHR-076)', async () => {
    for (const [who, what, file] of [
      ['pen', 'Chrome, transparent', webp({ flags: 0x30 })],
      ['pip', 'Firefox, lossy', webp({ chunk: 'VP8 ' })],
      ['pol', 'lossless', webp({ chunk: 'VP8L' })],
    ] as const) {
      // One story each: a second would meet the weekly submission limit.
      await person(who);
      const created = await call('POST', '/v1/stories', who, {
        body: {
          title: 'Words',
          primaryFormat: 'written',
          body: 'x'.repeat(250),
          themeIds: ['healing'],
        },
        headers: { 'idempotency-key': key() },
      });
      const id = created.body.id as string;
      const granted = await upload(who, id, 1, {
        format: 'image',
        contentType: 'image/webp',
        fileSizeBytes: 40_000,
        width: 1200,
        height: 900,
        expectedImage: null,
      });
      zone.files.set(granted.body.path, file);
      expect((await submit(who, id, 2)).status, what).toBe(200);
      // Back for changes and sent again: checked again, still fine.
      await run(
        admin,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $id), action: 'changesRequested', by: user:upadmin, staffEmail: 'upadmin@heisreal.today', comment: 'A little more' };`,
        { id },
      );
      const back = await call('GET', `/v1/account/stories/${id}`, who);
      expect(back.body).toMatchObject({
        status: 'editing',
        rejectionFeedback: 'A little more',
      });
      expect((await submit(who, id, back.body.version)).status, what).toBe(200);
    }
  });

  it('a video story’s thumbnail is checked at submit like any picture, and refused there; Bunny shows it later, so nothing is recorded on the video yet (REQ-SHR-094, REQ-SHR-182)', async () => {
    await person('vic');
    const id = await draft('vic');
    const video = (await upload('vic', id, 1)).body.headers.VideoId as string;
    bunny.arrived(video);
    const granted = await upload('vic', id, 2, {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 1200,
      height: 900,
      expectedImage: null,
    });
    expect(granted.status).toBe(200);
    const { path, version } = granted.body as { path: string; version: number };
    const recorded = async () =>
      (
        await rows(
          migrator,
          `SELECT thumbnailOf, thumbnailPath FROM ONLY type::record('storyFile', $video)`,
          { video },
        )
      )[0];

    // Not in our storage: the story isn't sent.
    const refused = await submit('vic', id, version);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('image_not_uploaded');
    expect(
      (await call('GET', `/v1/account/stories/${id}`, 'vic')).body.status,
    ).toBe('editing');

    zone.files.set(path, webp());
    expect((await submit('vic', id, version)).status).toBe(200);
    expect(await recorded()).toEqual({});
  });

  it('a written story takes no upload', async () => {
    await person('eve');
    const res = await call('POST', '/v1/stories', 'eve', {
      body: { title: 'Words', primaryFormat: 'written', body: 'x'.repeat(250) },
      headers: { 'idempotency-key': key() },
    });
    const refused = await upload('eve', res.body.id, 1);
    expect(refused.body.errors).toEqual([
      { pointer: '/format', message: 'this is a written story' },
    ]);
  });

  it('a resume or a replay signs no new link until the person agrees to the latest terms, testimony consent and sharing principles (plan 4e) (REQ-CON-017, REQ-CON-061)', async () => {
    await person('rex');
    const p = await t.person('user_rex');
    const id = await draft('rex');
    const k = key();
    const first = await upload('rex', id, 1, FILE, k);
    expect(first.status).toBe(200);
    const videoId = first.body.headers.VideoId;
    const written = await call('POST', '/v1/stories', 'rex', {
      body: { title: 'Words', primaryFormat: 'written', body: 'x'.repeat(250) },
      headers: { 'idempotency-key': key() },
    });
    const PICTURE = {
      format: 'image',
      contentType: 'image/webp',
      fileSizeBytes: 40_000,
      width: 900,
      height: 1200,
      expectedImage: null,
    };
    const ki = key();
    const picture = await upload('rex', written.body.id, 1, PICTURE, ki);
    expect(picture.status).toBe(200);
    // Every way of getting a fresh link for a file already granted: a resume, a video's replay
    // (the same Idempotency-Key) and a picture's replay.
    const again = async () => {
      const rs = [
        await upload('rex', id, 2, { ...FILE, resume: true }),
        await upload('rex', id, 1, FILE, k),
        await upload('rex', written.body.id, 1, PICTURE, ki),
      ];
      return rs.map((r) => [r.status, r.body.code]);
    };
    const renewed = async () =>
      (
        await rows(
          migrator,
          `SELECT VALUE renewedAt FROM type::record('storyFile', $v)`,
          { v: videoId },
        )
      ).filter(Boolean);

    await publishVersion(t, 'termsOfUseAgreement');
    expect(await again()).toEqual(
      Array(3).fill([403, 'terms_agreement_required']),
    );
    await agree(p, 'termsOfUse');
    await publishVersion(t, 'testimonyConsent');
    expect(await again()).toEqual(
      Array(3).fill([403, 'testimony_consent_required']),
    );
    await agree(p, 'testimonyConsent');
    await publishVersion(t, 'sharingPrinciples');
    expect(await again()).toEqual(
      Array(3).fill([403, 'sharing_principles_required']),
    );
    // Refused before anything was renewed: the draft wasn't touched.
    expect(await renewed()).toEqual([]);

    await agree(p, 'sharingPrinciples');
    expect((await again()).map(([status]) => status)).toEqual([200, 200, 200]);
    expect(await renewed()).toHaveLength(1);
  });
});
