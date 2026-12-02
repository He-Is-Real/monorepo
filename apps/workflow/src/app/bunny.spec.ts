import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BunnyCallFailed, BunnyLibrary } from './bunny';

/**
 * The writer's own look at a video before it believes a worker's "failed" (Part 1a): only
 * Bunny's own failure statuses may make a file unusable (REQ-MOD-100); a video Bunny has lost is
 * `gone`, which never blames the owner (REQ-MOD-106). The writer's real client and real fetch,
 * against a local server standing in for video.bunnycdn.com's Get Video.
 */
describe('the writer asks Bunny for a video’s status', () => {
  const LIBRARY = '424242';
  const KEY = 'library-key-for-tests';
  const ID = '0f0e0d0c-0b0a-4908-8706-000000000001';
  let server: Server;
  let origin: string;
  /** status 0: the connection is dropped with no answer. */
  let reply: { status: number; body: string };
  let asked: { method?: string; url?: string; key: unknown }[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      asked.push({
        method: req.method,
        url: req.url,
        key: req.headers['accesskey'],
      });
      if (reply.status === 0) {
        req.socket.destroy();
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    asked = [];
  });

  const bunny = new BunnyLibrary(
    {
      libraryId: LIBRARY,
      imagesCdnHost: 'images.example.b-cdn.net',
      soundCdnHost: 'sound.example.b-cdn.net',
      libraryKey: async () => ` ${KEY}\n`,
      imagesTokenKey: async () => 'images-key',
      soundTokenKey: async () => 'sound-key',
    },
    (url, init) =>
      fetch(String(url).replace('https://video.bunnycdn.com', origin), init),
  );
  const answering = (status: number, body: unknown) => {
    reply = {
      status,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    };
  };
  const failure = (call: Promise<unknown>) =>
    call.then(
      () => 'answered',
      (err: unknown) =>
        err instanceof BunnyCallFailed ? err.code : String(err),
    );

  it.each([
    [0, 'encoding'],
    [1, 'encoding'],
    [2, 'encoding'],
    [3, 'encoding'],
    [4, 'ready'],
    [5, 'failed'],
    [6, 'failed'],
    [7, 'encoding'],
    [8, 'encoding'],
  ])(
    'Bunny’s status %i reads as %s; only 5 and 6 are failures (REQ-MOD-100)',
    async (status, expected) => {
      answering(200, { guid: ID, status });
      expect(await bunny.videoStatus(ID)).toBe(expected);
      expect(asked).toEqual([
        { method: 'GET', url: `/library/${LIBRARY}/videos/${ID}`, key: KEY },
      ]);
    },
  );

  it('a video Bunny no longer has is gone, never failed (REQ-MOD-106)', async () => {
    answering(404, { message: 'Video not found' });
    expect(await bunny.videoStatus(ID)).toBe('gone');
  });

  it.each([
    [401, 'bunny_refused'],
    [403, 'bunny_refused'],
    [429, 'bunny_unreachable'],
    [500, 'bunny_unreachable'],
    [503, 'bunny_unreachable'],
    [400, 'bunny_error'],
  ])(
    'an answer of %i is the call’s failure (%s), never a status (REQ-MOD-100)',
    async (status, code) => {
      answering(status, {});
      expect(await failure(bunny.videoStatus(ID))).toBe(code);
    },
  );

  it.each([
    ['no status', { guid: ID }],
    ['a status that isn’t a number', { guid: ID, status: '5' }],
    ['a body that isn’t JSON', '<html>busy</html>'],
  ])(
    'an answer with %s is a bad reply, never a failure of the file (REQ-MOD-100)',
    async (_, body) => {
      answering(200, body);
      expect(await failure(bunny.videoStatus(ID))).toBe('bunny_bad_reply');
    },
  );

  it('asks Bunny nothing about an id that isn’t a video id', async () => {
    answering(200, { guid: ID, status: 5 });
    expect(await failure(bunny.videoStatus('../../collections'))).toBe(
      'bunny_error',
    );
    expect(asked).toEqual([]);
  });

  it('a connection Bunny drops is the call’s failure', async () => {
    reply = { status: 0, body: '' };
    expect(await failure(bunny.videoStatus(ID))).toBe('bunny_unreachable');
  });
});
