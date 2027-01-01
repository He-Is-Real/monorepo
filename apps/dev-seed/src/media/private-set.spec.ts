import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bucket } from '@google-cloud/storage';
import type { BunnyCaptions } from '@heisreal/story-cards/captions';
import { nonsense, NONSENSE_WORDS } from '../../testing/nonsense';
import { RefusedError } from '../app/config';
import { Bunny, type StreamVideo } from './bunny';
import { uploadPrivateSet } from './private-set';

/** Bunny's library and storage zone in memory, behind the HTTP calls the command makes. */
function fakeBunny() {
  const videos: StreamVideo[] = [];
  const files = new Map<string, number>();
  const writes: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const http = async (url: string, init: RequestInit = {}) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const method = init.method ?? 'GET';
    if (method !== 'GET') writes.push(`${method} ${pathname}`);
    if (hostname === 'uk.storage.bunnycdn.com') {
      const path = pathname.replace('/a-zone/', '');
      if (method === 'PUT') files.set(path, (init.body as Buffer).length);
      return json(
        [...files].map(([name, Length]) => ({
          ObjectName: name.replace(path, ''),
          Length,
          IsDirectory: false,
        })),
      );
    }
    const guid = pathname.split('/')[4];
    const video = videos.find((v) => v.guid === guid);
    if (!guid && method === 'GET') {
      const search = searchParams.get('search') ?? '';
      return json({ items: videos.filter((v) => v.title.includes(search)) });
    }
    if (!guid) {
      const { title } = JSON.parse(String(init.body)) as { title: string };
      const made = `video-${videos.length + 1}`;
      // Minutes long, and the 1280x720 stand-in Bunny makes for an audio file.
      videos.push({
        guid: made,
        title,
        status: 4,
        width: 1280,
        height: 720,
        length: 245,
        thumbnailFileName: 'thumbnail.jpg',
      });
      return json({ guid: made });
    }
    if (video && pathname.endsWith('/thumbnail'))
      video.thumbnailFileName = 'thumbnail_custom.jpg';
    return json(video);
  };
  return {
    bunny: new Bunny(
      {
        libraryId: '123',
        libraryKey: 'library-key-not-real',
        storageZone: 'a-zone',
        storagePassword: 'storage-password-not-real',
        storageHost: 'uk.storage.bunnycdn.com',
      },
      http as typeof fetch,
    ),
    videos,
    files,
    writes,
  };
}

function fakeBucket() {
  const files = new Map<string, string>();
  const order: string[] = [];
  const bucket = {
    name: 'a-bucket',
    file: (name: string) => ({
      save: async (text: string) => {
        files.set(name, text);
        order.push(name);
      },
    }),
  } as unknown as Bucket;
  return { bucket, files, order };
}

function fakeCaptions() {
  const held = new Map<string, string[]>();
  const added: string[] = [];
  const api: BunnyCaptions = {
    listCaptions: async (id) => held.get(id) ?? [],
    addCaptions: async (id, language) => {
      held.set(id, [language]);
      added.push(id);
    },
    deleteCaptions: async (id) => void held.delete(id),
  };
  return { api, added };
}

describe('uploading the private set from a folder', () => {
  let dir: string;
  let printed: string[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'private-set-'));
    printed = [];
    vi.spyOn(console, 'log').mockImplementation((line) => {
      printed.push(String(line));
    });
    write('dataset.json', JSON.stringify(nonsense()));
    write('zxq-one.mp4', 'a video');
    write('zxq-two.m4a', 'a sound');
    write('zxq-picture.webp', 'a picture');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true });
  });

  const write = (name: string, text: string) =>
    writeFileSync(join(dir, name), text);
  const setUp = () => {
    const bunny = fakeBunny();
    const bucket = fakeBucket();
    const captions = fakeCaptions();
    const run = (dryRun = false) =>
      uploadPrivateSet({
        dir,
        libraryId: '123',
        bunny: bunny.bunny,
        captionsApi: captions.api,
        bucket: bucket.bucket,
        imageSize: () => ({ width: 800, height: 600 }),
        dryRun,
      });
    return { bunny, bucket, captions, run };
  };
  const refusal = async (run: Promise<void>) => {
    const err = await run.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RefusedError);
    expect((err as Error).message).not.toMatch(NONSENSE_WORDS);
    return (err as Error).message;
  };

  it('puts each file at Bunny under its id, with the kind its name gives, and both JSON files in the bucket', async () => {
    const { bunny, bucket, captions, run } = setUp();
    await run();
    expect(bunny.videos.map((v) => v.title)).toEqual([
      'dev-seed-private/zxq-one',
      'dev-seed-private/zxq-two',
    ]);
    expect([...bunny.files.keys()]).toEqual([
      'dev-seed-private/zxq-picture.webp',
    ]);
    const record = readFileSync(join(dir, 'bunny-media.json'), 'utf8');
    expect(JSON.parse(record)).toEqual({
      libraryId: '123',
      clips: {
        'zxq-one': {
          kind: 'video',
          videoId: 'video-1',
          thumbnailPath: 'video-1/thumbnail.jpg',
          width: 1280,
          height: 720,
          durationSeconds: 245,
        },
        'zxq-two': {
          kind: 'audio',
          videoId: 'video-2',
          thumbnailPath: 'video-2/thumbnail_custom.jpg',
          width: 1280,
          height: 720,
          durationSeconds: 245,
        },
      },
      images: {
        'zxq-picture': {
          path: 'dev-seed-private/zxq-picture.webp',
          width: 800,
          height: 600,
        },
      },
    });
    expect(bucket.files.get('bunny-media.json')).toBe(record);
    expect(bucket.files.get('dataset.json')).toBe(JSON.stringify(nonsense()));
    // Never a dataset whose media the bucket doesn't say yet.
    expect(bucket.order).toEqual(['bunny-media.json', 'dataset.json']);
    // Only the published story's.
    expect(captions.added).toEqual(['video-1']);
  });

  it('prints no word of a story and no key', async () => {
    const { run } = setUp();
    await run(true);
    await run();
    expect(printed.length).toBeGreaterThan(0);
    expect(printed.join('\n')).not.toMatch(NONSENSE_WORDS);
    expect(printed.join('\n')).not.toContain('not-real');
  });

  it('uploads nothing the second time and writes the same record', async () => {
    const { bunny, captions, run } = setUp();
    await run();
    const record = readFileSync(join(dir, 'bunny-media.json'), 'utf8');
    bunny.writes.length = 0;
    captions.added.length = 0;
    await run();
    expect(bunny.writes).toEqual([]);
    expect(captions.added).toEqual([]);
    expect(readFileSync(join(dir, 'bunny-media.json'), 'utf8')).toBe(record);
  });

  it('changes nothing on a dry run', async () => {
    const { bunny, bucket, captions, run } = setUp();
    await run(true);
    expect(bunny.writes).toEqual([]);
    expect(captions.added).toEqual([]);
    expect(bucket.order).toEqual([]);
    expect(() => readFileSync(join(dir, 'bunny-media.json'))).toThrow('ENOENT');
  });

  it('refuses before any upload when files are missing or named twice, naming each', async () => {
    rmSync(join(dir, 'zxq-two.m4a'));
    rmSync(join(dir, 'zxq-picture.webp'));
    write('zxq-one.m4a', 'the same clip as sound');
    const { bunny, run } = setUp();
    const message = await refusal(run());
    expect(message).toContain('zxq-one: both');
    expect(message).toContain('zxq-two: no');
    expect(message).toContain('zxq-picture: no zxq-picture.webp');
    expect(bunny.writes).toEqual([]);
  });

  it('refuses before any upload when a story breaks a rule, its clip’s kind included', async () => {
    const dataset = nonsense();
    dataset.stories[0].format = 'audio';
    dataset.stories[1].themes = [];
    write('dataset.json', JSON.stringify(dataset));
    const { bunny, run } = setUp();
    const message = await refusal(run());
    expect(message).toContain("seed_x1: zxq-one isn't audio");
    expect(message).toContain('seed_x2: a submitted story needs a theme');
    expect(bunny.writes).toEqual([]);
  });

  it('fails when a picture was changed under the same id, which would keep the old one', async () => {
    const { bucket, run } = setUp();
    await run();
    bucket.order.length = 0;
    write('zxq-picture.webp', 'another, longer picture');
    await expect(run()).rejects.toThrow('give a changed picture a new id');
    expect(bucket.order).toEqual([]);
  });
});
