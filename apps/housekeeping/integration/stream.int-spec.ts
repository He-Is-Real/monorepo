import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BunnyStreamLibrary } from '../src/app/stream';

/**
 * The library list the nightly sweep of unused videos reads (REQ-DAT-011): housekeeping's real
 * client and real fetch against a local server standing in for video.bunnycdn.com, which pages
 * the library the way Bunny's List Videos does (`page`, `itemsPerPage`, `totalItems`). No
 * SurrealDB: it sits in this suite because housekeeping has no unit-test config.
 */
describe('Bunny Stream library list, as the sweep of unused videos reads it', () => {
  const LIBRARY = '424242';
  const KEY = 'library-key-for-tests';
  let server: Server;
  let origin: string;
  /** What the server answers for each page asked for (by number); 404 for any other. */
  let pages: Map<number, { status?: number; body: unknown }>;
  let asked: { page: string | null; perPage: string | null; key: unknown }[];

  const guid = (n: number) =>
    `0f0e0d0c-0b0a-4908-8706-${String(n).padStart(12, '0')}`;
  const video = (n: number, extra: Record<string, unknown> = {}) => ({
    guid: guid(n),
    title: `story-${n}`,
    dateUploaded: '2026-10-30T03:30:00.123',
    collectionId: '',
    ...extra,
  });

  const answer = (req: IncomingMessage) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== `/library/${LIBRARY}/videos`) return undefined;
    const page = url.searchParams.get('page');
    asked.push({
      page,
      perPage: url.searchParams.get('itemsPerPage'),
      key: req.headers['accesskey'],
    });
    return pages.get(Number(page));
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const found = answer(req);
      res.writeHead(found?.status ?? (found ? 200 : 404), {
        'content-type': 'application/json',
      });
      res.end(
        typeof found?.body === 'string'
          ? found.body
          : JSON.stringify(found?.body ?? {}),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    pages = new Map();
    asked = [];
  });

  const library = () =>
    new BunnyStreamLibrary(LIBRARY, KEY, (url, init) =>
      fetch(String(url).replace('https://video.bunnycdn.com', origin), init),
    );
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => video(from + i));

  it('reads every page of a library over one page long, with the library key, and says it saw all (REQ-DAT-011)', async () => {
    pages.set(1, { body: { totalItems: 230, items: range(1, 100) } });
    pages.set(2, { body: { totalItems: 230, items: range(101, 200) } });
    pages.set(3, { body: { totalItems: 230, items: range(201, 230) } });

    const { videos, complete } = await library().list();

    expect(complete).toBe(true);
    expect(videos.map((v) => v.guid)).toEqual(range(1, 230).map((v) => v.guid));
    expect(asked).toEqual(
      ['1', '2', '3'].map((page) => ({ page, perPage: '100', key: KEY })),
    );
  });

  it('stops at a full last page when the total says that was all, asking for no empty page (REQ-DAT-011)', async () => {
    pages.set(1, { body: { totalItems: 200, items: range(1, 100) } });
    pages.set(2, { body: { totalItems: 200, items: range(101, 200) } });

    const { videos, complete } = await library().list();

    expect(complete).toBe(true);
    expect(videos).toHaveLength(200);
    expect(asked.map((a) => a.page)).toEqual(['1', '2']);
  });

  it('reads each video’s time as UTC, its collection and caption languages, and skips an item with no id (REQ-DAT-011, REQ-TRN-022)', async () => {
    pages.set(1, {
      body: {
        totalItems: 4,
        items: [
          video(1, {
            captions: [
              { srclang: 'en', label: 'English' },
              { srclang: 'en-auto', label: 'English (auto)' },
            ],
          }),
          video(2, {
            title: 7,
            dateUploaded: 'not a time',
            collectionId: 'site-assets-collection',
          }),
          video(3, {
            dateUploaded: '2026-10-30T03:30:00+01:00',
            captions: 'not a list',
          }),
          { title: 'no guid' },
        ],
      },
    });

    const { videos, complete } = await library().list();

    expect(complete).toBe(true);
    expect(videos).toEqual([
      {
        guid: guid(1),
        title: 'story-1',
        created: new Date('2026-10-30T03:30:00.123Z'),
        collectionId: null,
        captions: ['en', 'en-auto'],
      },
      {
        guid: guid(2),
        title: '',
        created: null,
        collectionId: 'site-assets-collection',
        captions: [],
      },
      {
        guid: guid(3),
        title: 'story-3',
        created: new Date('2026-10-30T02:30:00.000Z'),
        collectionId: null,
        captions: null,
      },
    ]);
  });

  it('says it did not see all after 100 full pages, and asks for no more (REQ-DAT-011)', async () => {
    for (let page = 1; page <= 101; page++) {
      pages.set(page, {
        body: {
          totalItems: 20_000,
          items: range((page - 1) * 100 + 1, page * 100),
        },
      });
    }

    const { videos, complete } = await library().list();

    expect(complete).toBe(false);
    expect(videos).toHaveLength(10_000);
    expect(asked).toHaveLength(100);
  });

  it('fails rather than answer part of the library when a later page is refused or unreadable (REQ-DAT-011)', async () => {
    pages.set(1, { body: { totalItems: 300, items: range(1, 100) } });
    pages.set(2, { status: 503, body: {} });
    await expect(library().list()).rejects.toThrow(
      'Bunny Stream list answered 503',
    );

    pages.set(2, { body: { totalItems: 300 } });
    await expect(library().list()).rejects.toThrow(
      'Bunny Stream list answered no items',
    );

    pages.set(2, { body: 'not json' });
    await expect(library().list()).rejects.toThrow();
  });
});
