import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BunnyStreamApi } from './bunny-stream';

// The library key (AccessKey) goes to Bunny's API only (Codex #133 round 1): if an answer
// redirects, the call fails rather than sending the key on to wherever it points. Real fetch,
// against a local server standing in for video.bunnycdn.com that redirects every call.
describe('Bunny Stream calls never follow a redirect with the library key', () => {
  const ID = '0f0e0d0c-0b0a-4908-8706-000000000001';
  let server: Server;
  let origin: string;
  const reachedElsewhere: (string | undefined)[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith('/elsewhere')) {
        reachedElsewhere.push(req.headers['accesskey'] as string | undefined);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ guid: ID, status: 4, length: 30 }));
        return;
      }
      res.writeHead(307, { location: '/elsewhere' });
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  const api = new BunnyStreamApi('42', 'library-key', (url, init) =>
    fetch(String(url).replace('https://video.bunnycdn.com', origin), init),
  );

  it.each([
    ['create', () => api.createVideo('story-id')],
    ['read', () => api.video(ID)],
    ['delete', () => api.deleteVideo(ID)],
  ])('%s', async (_, call) => {
    await expect(call()).rejects.toThrow();
    expect(reachedElsewhere).toEqual([]);
  });
});

it.each([
  ['A1'.repeat(32), 'a1'.repeat(32)],
  [null, null],
  ['not a fingerprint', null],
])(
  'a video’s fingerprint is the SHA-256 Bunny names for its uploaded file, %s (REQ-MOD-158)',
  async (originalHash, expected) => {
    const api = new BunnyStreamApi('42', 'key', async () =>
      Response.json({ status: 4, length: 3, originalHash }),
    );
    const id = '0f0e0d0c-0b0a-4908-8706-000000000001';
    expect((await api.video(id))?.originalHash).toBe(expected);
  },
);

it.each([
  [
    'the size',
    () => Response.json({ success: true, data: { originals: 113037 } }),
    113037,
  ],
  [
    'nothing measured yet',
    () => Response.json({ success: true, data: { originals: 0 } }),
    null,
  ],
  [
    'an answer that says it failed',
    () => Response.json({ success: false, data: { originals: 113037 } }),
    null,
  ],
  [
    'a size that isn’t a whole number',
    () => Response.json({ success: true, data: { originals: 1.5 } }),
    null,
  ],
  ['too many calls', () => new Response(null, { status: 429 }), null],
  ['an error of its own', () => new Response('<html>', { status: 502 }), null],
  ['an answer that isn’t JSON', () => new Response('<html>'), null],
  ['no answer', () => Promise.reject(new TypeError('fetch failed')), null],
])(
  'a file’s real size, or none when Bunny may give it soon: %s (REQ-SHR-201)',
  async (_, answer, expected) => {
    const api = new BunnyStreamApi('42', 'key', async () => answer());
    const id = '0f0e0d0c-0b0a-4908-8706-000000000001';
    expect(await api.originalBytes(id)).toBe(expected);
  },
);

it('a refusal to give a file’s size is an error, not “ask again” (REQ-ERR-038)', async () => {
  const api = new BunnyStreamApi(
    '42',
    'key',
    async () => new Response(null, { status: 401 }),
  );
  await expect(
    api.originalBytes('0f0e0d0c-0b0a-4908-8706-000000000001'),
  ).rejects.toThrow('401');
});
