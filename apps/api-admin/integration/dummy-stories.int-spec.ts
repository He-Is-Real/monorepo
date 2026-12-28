import { createHash } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import {
  createPeople,
  rows,
  type TestDatabase,
} from '@heisreal/database/integration-testing';
// Test-only, as in api-public-read's browse.int-spec.ts: the real dev data set and its reset live
// in dev-seed (a devDependency, never in the image).
// eslint-disable-next-line @nx/enforce-module-boundaries
import {
  DATASET,
  devDatabase,
  PICTURE_STORY,
  resetDev,
} from '@heisreal/dev-seed/testing';
import { API_OPTIONS } from '@heisreal/http';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { MediaUrls } from '@heisreal/story-cards';
import { BUNNY_STREAM } from '@heisreal/story-cards/bunny-stream';
import { deleteStoryFolder } from '@heisreal/story-cards/upload-signing';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';

const ZONE = {
  name: 'images-test',
  password: 'zone-password',
  host: 'uk-s3.storage.bunnycdn.com',
  region: 'uk',
};

/** The images zone in memory, behind the two addresses the code calls: S3 and Edge Storage. */
class FakeZone {
  readonly files = new Map<string, Buffer>();

  constructor() {
    // What a developer uploaded once (dev-seed's upload-media).
    for (const { image } of DATASET.stories)
      if (image)
        this.files.set(`dev-seed/${image.file}.webp`, Buffer.from(image.file));
  }

  async answer(url: URL, init: RequestInit = {}): Promise<Response> {
    const path = url.pathname.replace(`/${ZONE.name}/`, '');
    const method = init.method ?? 'GET';
    if (url.host === ZONE.host) {
      if (method === 'PUT') {
        this.files.set(path, Buffer.from(init.body as Uint8Array));
        return new Response(null, { status: 200 });
      }
      const bytes = this.files.get(path);
      return new Response(bytes && new Uint8Array(bytes), {
        status: bytes ? 200 : 404,
      });
    }
    const inside = [...this.files].filter(([p]) => p.startsWith(path));
    if (inside.length === 0) return new Response(null, { status: 404 });
    if (method === 'DELETE') {
      for (const [p] of inside) this.files.delete(p);
      return Response.json({}, { status: 200 });
    }
    return Response.json(
      inside.map(([p, bytes]) => ({
        ObjectName: p.slice(path.length),
        Checksum: createHash('sha256')
          .update(bytes)
          .digest('hex')
          .toUpperCase(),
      })),
    );
  }
}

/**
 * The dummy stories, moderated as a person does on dev: the real reset, api-admin's real AppModule
 * and its real check of the picture, against the images zone in memory.
 */
describe('moderating dev’s dummy stories (api-admin)', () => {
  const zone = new FakeZone();
  let t: TestDatabase;
  let seeder: Surreal;
  let migrator: Surreal;
  let clerk: TestClerk;
  let app: NestExpressApplication;
  let url: string;

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    {
      role = 'Moderator',
      ifMatch,
      body,
    }: { role?: string; ifMatch?: string; body?: unknown } = {},
  ) {
    const res = await fetch(`${url}/v1/moderation/stories/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${clerk.token('user_mod', { role })}`,
        ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }

  /** Opens the review page and presses the button. */
  async function decide(
    id: string,
    what: 'approve' | 'hide' | 'show',
    body?: unknown,
  ) {
    const page = await call('GET', id);
    expect(page.status, id).toBe(200);
    return call('POST', `${id}/${what}`, {
      ifMatch: `"${page.body.reviewTag}"`,
      body,
    });
  }

  /** What the nightly run does with the queued folders, every one due at last. */
  async function nightlyDeletes() {
    const folders = await rows<string>(
      migrator,
      `SELECT VALUE ref FROM pendingDeletion WHERE kind = 'image'`,
    );
    for (const folder of folders) await deleteStoryFolder(ZONE, folder);
  }

  beforeAll(async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', ((input, init) => {
      const to = new URL(input instanceof Request ? input.url : input);
      return to.hostname.endsWith('.bunnycdn.com')
        ? zone.answer(to, init)
        : realFetch(input, init);
    }) as typeof fetch);
    vi.stubEnv('BUNNY_STORAGE_PASSWORD_SECRET', 'bunny-storage-password');
    vi.stubEnv('BUNNY_STORAGE_ZONE', ZONE.name);
    vi.stubEnv('BUNNY_STORAGE_S3_HOST', ZONE.host);
    vi.stubEnv('BUNNY_STORAGE_S3_REGION', ZONE.region);

    ({ t, seeder } = await devDatabase({ environment: 'dev' }));
    migrator = await t.migrator();
    await createPeople(t, { mod: 'user_mod' });
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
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
      .useValue({
        accessSecretVersion: async () => [{ payload: { data: ZONE.password } }],
      })
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .overrideProvider(MediaUrls)
      .useValue(new MediaUrls(null))
      // A placeholder's made-up id has no video, as at Bunny.
      .overrideProvider(BUNNY_STREAM)
      .useValue({
        video: async (id: string) =>
          id.startsWith('00000000-')
            ? null
            : {
                status: 4,
                originalHash: createHash('sha256').update(id).digest('hex'),
                thumbnailFileName: 'thumbnail.jpg',
              },
        deleteVideo: async () => undefined,
      })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      ...API_OPTIONS,
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  beforeEach(() => resetDev(seeder, ZONE));
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app?.close();
    await t?.close();
  });

  it('every waiting one is approved, or its title says why it can’t be (REQ-DEVS-004)', async () => {
    const answers = [];
    for (const { id, title } of DATASET.stories.filter(
      (s) => s.status === 'pending',
    )) {
      const { status } = await decide(id, 'approve');
      const saysWhy = /can’t be approved/.test(title);
      answers.push({ id, approved: status === 200, saysWhy });
    }
    expect(answers).toEqual(
      answers.map(({ id, saysWhy }) => ({ id, approved: !saysWhy, saysWhy })),
    );
    expect(answers).toContainEqual({
      id: PICTURE_STORY,
      approved: true,
      saysWhy: false,
    });
  });

  it('one with a picture is approved, taken down and shown again (REQ-MOD-158, REQ-DEVS-004)', async () => {
    for (const [what, body] of [
      ['approve'],
      ['hide', { reason: 'A test took this dummy story down.' }],
      ['show'],
    ] as const) {
      expect(await decide(PICTURE_STORY, what, body), what).toMatchObject({
        status: 200,
      });
    }
  });

  it('one with a picture can be approved again after a nightly run, a Delete and the next reset (REQ-DEVS-004)', async () => {
    await nightlyDeletes();
    expect(await decide(PICTURE_STORY, 'approve')).toMatchObject({
      status: 200,
    });

    const removed = await call('DELETE', PICTURE_STORY, { role: 'Admin' });
    expect(removed.status).toBe(204);
    await nightlyDeletes();
    expect(
      [...zone.files.keys()].filter((p) => p.includes(PICTURE_STORY)),
    ).toEqual([]);

    await resetDev(seeder, ZONE);
    await nightlyDeletes();
    expect(await decide(PICTURE_STORY, 'approve')).toMatchObject({
      status: 200,
    });
  });
});
