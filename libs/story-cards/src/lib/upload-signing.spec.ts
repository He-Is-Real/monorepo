import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  deleteStoryFolder,
  deleteStoryImage,
  storyImageFingerprint,
} from './upload-signing';

/**
 * A deleted story's picture folder, deleted at Bunny's Edge Storage (REQ-PRO-022, REQ-DAT-031):
 * the real call and real fetch against a local server standing in for uk.storage.bunnycdn.com.
 * Only the one story's folder may be named: a malformed name must never widen the delete to
 * `stories/` or the zone.
 */
describe('a deleted story’s picture folder at Bunny', () => {
  const zone = {
    name: 'heisreal-images',
    password: 'zone-password',
    host: 'uk-s3.storage.bunnycdn.com',
  };
  let server: Server;
  let origin: string;
  let status: number;
  let deleted: { method?: string; url?: string; key: unknown }[];
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    server = createServer((req, res) => {
      deleted.push({
        method: req.method,
        url: req.url,
        key: req.headers['accesskey'],
      });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{"HttpCode":200,"Message":"File deleted successfuly."}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    status = 200;
    deleted = [];
    vi.stubGlobal('fetch', ((url, init) =>
      realFetch(
        String(url).replace('https://uk.storage.bunnycdn.com', origin),
        init,
      )) as typeof fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['the folder the queue names', 'stories/s1_abc/'],
    [
      'a picture in it (rows queued before 2026-10-31)',
      'stories/s1_abc/0123456789abcdef0123456789abcdef.webp',
    ],
  ])(
    'deletes the whole folder for %s, with the zone’s password (REQ-PRO-022, REQ-DAT-031)',
    async (_, folder) => {
      await deleteStoryFolder(zone, folder);
      expect(deleted).toEqual([
        {
          method: 'DELETE',
          url: '/heisreal-images/stories/s1_abc/',
          key: 'zone-password',
        },
      ]);
    },
  );

  it('is done when the folder is already gone (REQ-DAT-031)', async () => {
    status = 404;
    await expect(deleteStoryFolder(zone, 'stories/s1/')).resolves.toBe(
      undefined,
    );
  });

  it.each([401, 500, 503])(
    'fails on an answer of %i, so the delete stays queued',
    async (answer) => {
      status = answer;
      await expect(deleteStoryFolder(zone, 'stories/s1/')).rejects.toThrow(
        `The images zone answered ${answer} to deleting a story’s folder`,
      );
    },
  );

  it.each([
    'stories/',
    'stories//',
    'stories/../',
    'stories/s1',
    'stories/s1/other.webp',
    'stories/s1/sub/',
    'site/s1/',
    '',
  ])('refuses %j, asking Bunny nothing', async (folder) => {
    await expect(deleteStoryFolder(zone, folder)).rejects.toThrow(
      'Not a story’s folder',
    );
    expect(deleted).toEqual([]);
  });

  it('refuses a zone host with no Edge Storage counterpart, asking Bunny nothing', async () => {
    await expect(
      deleteStoryFolder({ ...zone, host: 'images.example.com' }, 'stories/s1/'),
    ).rejects.toThrow('No Edge Storage host for images.example.com');
    expect(deleted).toEqual([]);
  });
});

// The images zone's password (AccessKey) goes to Bunny's Edge Storage only: if an answer redirects,
// the delete fails rather than sending the key on to wherever it points. Real fetch, against a local
// server standing in for uk.storage.bunnycdn.com that answers every call with a 307 to a second local
// origin; the second origin records any key that reaches it.
describe('Edge Storage deletes never follow a redirect with the zone’s password', () => {
  const zone = {
    name: 'heisreal-images',
    password: 'zone-password',
    host: 'uk-s3.storage.bunnycdn.com',
  };
  let storage: Server;
  let elsewhere: Server;
  let storageOrigin: string;
  const reachedElsewhere: (string | undefined)[] = [];
  const realFetch = globalThis.fetch;

  const listen = async (server: Server) => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  beforeAll(async () => {
    elsewhere = createServer((req, res) => {
      reachedElsewhere.push(req.headers['accesskey'] as string | undefined);
      res.writeHead(200);
      res.end();
    });
    const elsewhereOrigin = await listen(elsewhere);
    storage = createServer((req, res) => {
      res.writeHead(307, { location: `${elsewhereOrigin}${req.url}` });
      res.end();
    });
    storageOrigin = await listen(storage);
  });
  afterAll(async () => {
    await new Promise((r) => storage.close(r));
    await new Promise((r) => elsewhere.close(r));
  });
  beforeEach(() => {
    reachedElsewhere.length = 0;
    vi.stubGlobal('fetch', ((url, init) =>
      realFetch(
        String(url).replace('https://uk.storage.bunnycdn.com', storageOrigin),
        init,
      )) as typeof fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['a story’s folder', () => deleteStoryFolder(zone, 'stories/s1_abc/')],
    [
      'a story’s picture',
      () =>
        deleteStoryImage(
          zone,
          'stories/s1_abc/0123456789abcdef0123456789abcdef.webp',
        ),
    ],
  ])('deleting %s', async (_, call) => {
    await expect(call()).rejects.toThrow();
    expect(reachedElsewhere).toEqual([]);
  });
});

/**
 * The stored picture's fingerprint, read from a folder listing as uk.storage.bunnycdn.com answers it
 * (checked on dev). The moderation tests use a stand-in for it, so the parsing is checked here.
 */
describe('a story’s picture’s fingerprint in the images zone', () => {
  const zone = {
    name: 'heisreal-images',
    password: 'zone-password',
    host: 'uk-s3.storage.bunnycdn.com',
  };
  const name = `${'a'.repeat(32)}.webp`;
  const path = `stories/s1/${name}`;
  const answers = (status: number, body: unknown) => {
    const asked = vi.fn(async () => Response.json(body, { status }));
    vi.stubGlobal('fetch', asked);
    return asked;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('is the checksum of that picture among the story’s pictures (REQ-MOD-158)', async () => {
    const asked = answers(200, [
      { ObjectName: `${'b'.repeat(32)}.webp`, Checksum: 'B'.repeat(64) },
      { ObjectName: name, Checksum: 'A1'.repeat(32) },
    ]);
    expect(await storyImageFingerprint(zone, path)).toBe('a1'.repeat(32));
    expect(asked).toHaveBeenCalledWith(
      'https://uk.storage.bunnycdn.com/heisreal-images/stories/s1/',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it.each([
    ['no such folder', 404, {}],
    ['no such picture', 200, []],
    ['no checksum', 200, [{ ObjectName: name, Checksum: null }]],
  ])('is none with %s (REQ-MOD-158)', async (_, status, body) => {
    answers(status, body);
    expect(await storyImageFingerprint(zone, path)).toBeNull();
  });

  it.each([
    ['refused', 401, { Message: 'Unauthorized' }],
    ['down', 503, {}],
    ['unclear', 200, { Message: 'ok' }],
  ])('throws when the zone is %s (REQ-MOD-097)', async (_, status, body) => {
    answers(status, body);
    await expect(storyImageFingerprint(zone, path)).rejects.toThrow();
  });
});
