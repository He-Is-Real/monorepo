import type { INestApplication } from '@nestjs/common';
import {
  rows,
  run,
  type TestDatabase,
} from '@heisreal/database/integration-testing';
// The dev dataset and its loader, reused (test-only; never in the image: a devDependency).
// An allowed import of an app, as in api-admin's dummy-stories.int-spec.ts: this test needs the real dev data set, which lives in
// dev-seed. Moving it to a library is a code move, not done here.
// eslint-disable-next-line @nx/enforce-module-boundaries
import {
  DATASET,
  devDatabaseWithDataset,
  type StoryFixture,
} from '@heisreal/dev-seed/testing';
import { MediaUrls, mediaConfigFromEnv } from '@heisreal/story-cards';
import { startPublicRead } from './app';

/**
 * M1 step 6a: browse, search and related over the whole dummy dataset, loaded by the
 * real dev-seed reset into SurrealDB 3.2.4, read by api-public-read's controllers on its own
 * read-only login.
 */
interface Card {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  bylineName: string | null;
  primaryFormat: string;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  thumbnailWidth: number | null;
  thumbnailHeight: number | null;
  image: {
    url: null;
    width: number;
    height: number;
  } | null;
  textLength: number;
  themes: { id: string; name: string }[];
  publishedAt: string;
}
interface Page {
  data: Card[];
  nextCursor: string | null;
}

/** Media link signing with test keys, on the given clock. */
const signing = (now: () => number) =>
  new MediaUrls(
    {
      config: mediaConfigFromEnv({
        BUNNY_STREAM_LIBRARY_ID: '786537',
        BUNNY_STREAM_CDN_HOST: 'vz-test.b-cdn.net',
        BUNNY_IMAGES_CDN_HOST: 'images-test.b-cdn.net',
        BUNNY_STREAM_TOKEN_KEY_SECRET: 'bunny-stream-token-key',
        BUNNY_IMAGES_TOKEN_KEY_SECRET: 'bunny-images-token-key',
      }) as NonNullable<ReturnType<typeof mediaConfigFromEnv>>,
      streamKey: 'stream-key',
      imagesKey: 'images-key',
    },
    now,
  );

const approved = DATASET.stories.filter((s) => s.status === 'approved');
/** A dataset theme's id, by its key. */
const themeId = (key: string) =>
  (DATASET.themes.find((th) => th.key === key) as { id: string }).id;
const unpublished = DATASET.stories.filter((s) => s.status !== 'approved');
// The test publishes seed_v02 at seed_v01's instant: ties are broken by id, newest id first.
const TIED = { with: 'seed_v01', moved: 'seed_v02' };
const TIED_DATASET = {
  ...DATASET,
  stories: DATASET.stories.map((s) =>
    s.id === TIED.moved
      ? {
          ...s,
          publishedDaysAgo: approved.find((a) => a.id === TIED.with)
            ?.publishedDaysAgo,
        }
      : s,
  ),
};
const daysAgo = (s: StoryFixture) =>
  s.id === TIED.moved
    ? (approved.find((a) => a.id === TIED.with)?.publishedDaysAgo ?? 0)
    : (s.publishedDaysAgo ?? 0);
const latestFirst = [...approved]
  .sort((a, b) => daysAgo(a) - daysAgo(b) || (a.id < b.id ? 1 : -1))
  .map((s) => s.id);

describe('browse API over the dev dataset', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;
  let passTime: (ms: number) => void;

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${url}${path}`, { headers, redirect: 'manual' });
  const page = async (path: string): Promise<Page> => {
    const res = await get(path);
    expect(res.status).toBe(200);
    return (await res.json()) as Page;
  };
  /** Follows nextCursor to the end; returns the ids in order and the number of pages. */
  const walk = async (query: string) => {
    const ids: string[] = [];
    let pages = 0;
    let cursor: string | null = null;
    do {
      const sep = query ? '&' : '';
      const p = await page(
        `/v1/stories?${query}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      ids.push(...p.data.map((c) => c.id));
      cursor = p.nextCursor;
      pages++;
      expect(pages).toBeLessThan(100);
    } while (cursor);
    return { ids, pages };
  };

  beforeAll(async () => {
    t = await devDatabaseWithDataset(TIED_DATASET);
    ({ app, url, passTime } = await startPublicRead(t));
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  describe('GET /v1/stories', () => {
    it('lists every published story once, newest first, with ties broken by id', async () => {
      const first = await page('/v1/stories');
      expect(first.data).toHaveLength(Math.min(20, approved.length));
      const { ids } = await walk('');
      expect(ids).toEqual(latestFirst);
    });

    it.each([1, 2, 5, 15, 16, 50])(
      'pages of %i give the same order, nothing lost or repeated',
      async (limit) => {
        const { ids, pages } = await walk(`limit=${limit}`);
        expect(ids).toEqual(latestFirst);
        // The last page is the one that isn't full; an exact multiple ends with the full page.
        expect(pages).toBe(Math.max(1, Math.ceil(approved.length / limit)));
      },
    );

    it('sorts oldest first', async () => {
      const { ids } = await walk('sort=oldest&limit=4');
      expect(ids).toEqual([...latestFirst].reverse());
    });

    it('never lists unpublished stories', async () => {
      const { ids } = await walk('limit=50');
      for (const s of unpublished) expect(ids).not.toContain(s.id);
      const all = JSON.stringify((await page('/v1/stories?limit=50')).data);
      for (const s of unpublished) expect(all).not.toContain(s.slug);
    });

    it.each(['video', 'audio', 'written'])(
      'filters by format: %s',
      async (format) => {
        const { ids } = await walk(`format=${format}&limit=3`);
        expect(ids).toEqual(
          latestFirst.filter(
            (id) => approved.find((s) => s.id === id)?.format === format,
          ),
        );
      },
    );

    it('gives a video card its size, duration and themes, and no playback or storage data', async () => {
      const { data } = await page('/v1/stories?format=video&limit=50');
      const v01 = data.find((c) => c.id === 'seed_v01') as Card;
      expect(v01).toEqual({
        id: 'seed_v01',
        slug: 'test-video-vertical-phone',
        title: 'Test video: a vertical phone clip',
        excerpt:
          'Dummy video story (9:16) with text, for the development site.',
        bylineName: 'Ruth (test)',
        primaryFormat: 'video',
        durationSeconds: 12,
        thumbnailUrl: null,
        thumbnailWidth: 360,
        thumbnailHeight: 640,
        image: null,
        textLength: 61,
        themes: [
          { id: themeId('faith'), name: 'Faith' },
          { id: themeId('healing'), name: 'Healing' },
          { id: themeId('hope'), name: 'Hope' },
        ],
        publishedAt: expect.any(String),
      });
      expect(Date.parse(v01.publishedAt)).not.toBeNaN();
      const all = JSON.stringify(data);
      for (const leak of [
        'bunnyVideoId',
        'thumbnailPath',
        'playbackUrl',
        'searchText',
        'body',
        'submitter',
        'version":7',
      ])
        expect(all).not.toContain(leak);
    });

    it('gives a written card its image shape (never its path) and a bounded excerpt', async () => {
      const { data } = await page('/v1/stories?format=written&limit=50');
      const w01 = data.find((c) => c.id === 'seed_w01') as Card;
      expect(w01.image).toEqual({
        url: null,
        width: 1200,
        height: 1600,
      });
      expect(w01.thumbnailWidth).toBeNull();
      expect(w01.durationSeconds).toBeNull();
      expect(JSON.stringify(w01)).not.toContain('.webp');
      for (const card of data)
        expect(card.textLength).toBeGreaterThanOrEqual(200);
    });

    it('bounds every excerpt; the 4,800-character text is cut at a word', async () => {
      const { data } = await page('/v1/stories?limit=50');
      for (const card of data)
        expect([...card.excerpt].length).toBeLessThanOrEqual(241);
      const a03 = data.find((c) => c.id === 'seed_a03') as Card;
      expect(a03.excerpt).toMatch(/[a-z]…$/);
      expect(a03.excerpt.length).toBeGreaterThan(200);
    });

    it('sends no-store (D51) and a weak ETag; If-None-Match answers 304', async () => {
      const res = await get('/v1/stories?limit=3');
      expect(res.headers.get('cache-control')).toBe('no-store');
      const etag = res.headers.get('etag') as string;
      expect(etag).toMatch(/^W\/"[A-Za-z0-9_-]{27}"$/);
      const again = await get('/v1/stories?limit=3', {
        'if-none-match': etag,
      });
      expect(again.status).toBe(304);
      expect(again.headers.get('etag')).toBe(etag);
      expect(again.headers.get('cache-control')).toBe('no-store');
      expect(
        (await get('/v1/stories?limit=4', { 'if-none-match': etag })).status,
      ).toBe(200);
    });

    // A sample: the parsing rules are browse.query.spec.ts's; this is the HTTP answer.
    it.each([
      ['limit=0', '/limit'],
      ['theme=not%20an%20id', '/theme'],
      [`q=${'a'.repeat(201)}`, '/q'],
    ])('refuses %s with a 400 problem', async (query, pointer) => {
      const res = await get(`/v1/stories?${query}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toContain(
        'application/problem+json',
      );
      const problem = (await res.json()) as {
        code: string;
        errors: { pointer: string }[];
      };
      expect(problem.errors.map((e) => e.pointer)).toContain(pointer);
      // Never echoes what was sent.
      expect(JSON.stringify(problem)).not.toContain('Not A Slug');
      expect(JSON.stringify(problem)).not.toContain('aaaaaaaaaa');
    });

    describe('forged relevance scores', () => {
      const withScore = async (score: number) => {
        const { nextCursor } = await page('/v1/stories?q=test&limit=2');
        const decoded = JSON.parse(
          Buffer.from(nextCursor as string, 'base64url').toString(),
        ) as { k: unknown[] };
        const forged = Buffer.from(
          JSON.stringify({ ...decoded, k: [score, decoded.k[1]] }),
        ).toString('base64url');
        return get(`/v1/stories?q=test&limit=2&cursor=${forged}`);
      };

      it('still takes the largest safe score: the page after it is the whole list', async () => {
        const res = await withScore(Number.MAX_SAFE_INTEGER);
        expect(res.status).toBe(200);
        const all = (await page('/v1/stories?q=test&limit=2')).data;
        expect(((await res.json()) as Page).data).toEqual(all);
      });
    });

    it('takes a forged but valid position as a place in the same public list', async () => {
      const { nextCursor } = await page('/v1/stories?limit=2');
      const decoded = JSON.parse(
        Buffer.from(nextCursor as string, 'base64url').toString(),
      ) as { k: unknown[] };
      const forged = Buffer.from(
        JSON.stringify({ ...decoded, k: ['2000-01-01T00:00:00Z', 'zzz'] }),
      ).toString('base64url');
      // Nothing was published before 2000, so the page is empty. A forged position only moves
      // within the same public list: the filters come from the query string, not the cursor.
      expect(await page(`/v1/stories?limit=2&cursor=${forged}`)).toEqual({
        data: [],
        nextCursor: null,
      });
    });

    it('refuses a cursor from other filters', async () => {
      const { nextCursor } = await page('/v1/stories?limit=2');
      const res = await get(
        `/v1/stories?limit=2&format=video&cursor=${encodeURIComponent(nextCursor as string)}`,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'invalid_cursor' });
    });
  });

  describe('cards by id (hearts kept on a device, M2)', () => {
    it('answers the public stories among the ids, newest first, and nothing else', async () => {
      const ids = [
        ...latestFirst.slice(0, 3).reverse(),
        unpublished[0].id,
        'no_such_story',
      ];
      const { data, nextCursor } = await page(
        `/v1/stories?${ids.map((id) => `id=${id}`).join('&')}`,
      );
      expect(data.map((c) => c.id)).toEqual(latestFirst.slice(0, 3));
      expect(nextCursor).toBeNull();
    });

    it('takes up to 50 ids, on their own', async () => {
      const fifty = Array.from({ length: 50 }, (_, i) => `id=s${i}`).join('&');
      expect((await get(`/v1/stories?${fifty}`)).status).toBe(200);
      for (const query of [
        `${fifty}&id=s50`,
        'id=bad%20id',
        `id=${latestFirst[0]}&theme=${themeId('doubt')}`,
        `id=${latestFirst[0]}&limit=5`,
        `id=${latestFirst[0]}&sort=oldest`,
      ]) {
        const res = await get(`/v1/stories?${query}`);
        expect(res.status, query).toBe(400);
        expect(await res.text(), query).not.toContain('bad id');
      }
    });
  });

  describe('search (q)', () => {
    const search = async (q: string, extra = '') =>
      (await walk(`q=${encodeURIComponent(q)}${extra}`)).ids;

    it('finds words in the title and text, by stem (REQ-BRW-033)', async () => {
      expect(await search('skeleton')).toContain('seed_w06');
      // "panoramas" stems to "panorama" (snowball, English).
      expect(await search('panoramas')).toContain('seed_w04');
    });

    it('finds a video story by its text, which its page shows; no answer has a description (REQ-BRW-033, REQ-BRW-038, BWF1)', async () => {
      const { ids } = await walk('format=video');
      const video = approved.find((s) => s.id === 'seed_v01') as StoryFixture;
      expect(ids).toContain(video.id);
      const word = 'development';
      expect(video.title.toLowerCase()).not.toContain(word);
      expect(await search(word)).toContain(video.id);
      const story = await (await get(`/v1/stories/${video.slug}`)).json();
      expect(story).toMatchObject({ primaryFormat: 'video', body: video.body });
      expect(story).not.toHaveProperty('description');
      const card = (await page('/v1/stories?limit=50')).data.find(
        (c) => c.id === video.id,
      );
      expect(card).not.toHaveProperty('description');
      expect(card?.excerpt).toBe(video.body);
    });

    it.each([
      ['Greek', 'Δοκιμαστική'],
      ['Korean', '이야기'],
      ['Arabic', 'تجريبية'],
    ])('finds the non-Latin story by a %s word', async (_, word) => {
      expect(await search(word)).toEqual(['seed_v06']);
    });

    it('finds non-Latin words in the text too', async () => {
      expect(await search('텍스트입니다')).toEqual(['seed_w04']);
    });

    it('finds only published stories (REQ-BRW-031)', async () => {
      const ids = await search('test', '&limit=50');
      expect(ids.length).toBeGreaterThan(0);
      for (const s of unpublished) expect(ids).not.toContain(s.id);
    });

    it('pages search results by relevance without losing or repeating any', async () => {
      const all = await search('test', '&limit=50');
      expect(await search('test', '&limit=3')).toEqual(all);
      expect(new Set(all).size).toBe(all.length);
    });

    // The reproduction from Codex's #187 review: with search over the story table, a private
    // draft being created or deleted moved published stories' scores, so the relevance cursor
    // (and sometimes the order) changed under a visitor. Search option A (Joel, 2026-11-06):
    // scores are computed over published stories only.
    it('keeps best-match pages, scores and cursors the same while drafts come and go (REQ-BRW-031)', async () => {
      const pages = async () => {
        const out: Page[] = [];
        let cursor: string | null = null;
        do {
          passTime(31_000); // past the answer cache
          const p = await page(
            `/v1/stories?q=test&sort=relevance&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
          );
          out.push(p);
          cursor = p.nextCursor;
        } while (cursor);
        return out;
      };
      const before = await pages();
      expect(before.length).toBeGreaterThan(1);
      const migrator = await t.migrator();
      const person = DATASET.stories[0].submitter;
      for (let i = 0; i < 5; i++) {
        await run(
          migrator,
          `CREATE type::record('story', $id) CONTENT {
             submitter: type::record('user', $person), slug: $id, title: 'test test test',
             body: $body, primaryFormat: 'written',
             themeRefs: [] }`,
          {
            id: `draft-test-${i}`,
            person,
            body: `test ${'test words '.repeat(30)}`,
          },
        );
      }
      expect(await pages()).toEqual(before);
      await run(
        migrator,
        `DELETE story WHERE string::starts_with(slug, 'draft-test-')`,
      );
      expect(await pages()).toEqual(before);
    });

    it('sorts search results by date when asked', async () => {
      const ids = await search('test', '&sort=latest&limit=4');
      expect(ids).toEqual(latestFirst.filter((id) => ids.includes(id)));
      const oldest = await search('test', '&sort=oldest&limit=4');
      expect(oldest).toEqual([...ids].reverse());
    });

    it('answers a query with no words in it with no stories', async () => {
      expect(await page('/v1/stories?q=%21%21%21')).toEqual({
        data: [],
        nextCursor: null,
      });
    });

    it('treats a blank query as no query', async () => {
      expect((await walk('q=%20%20')).ids).toEqual(latestFirst);
    });

    it('takes SurrealQL in q as plain text', async () => {
      expect(
        (
          await get(
            `/v1/stories?q=${encodeURIComponent("'; DELETE story; --")}`,
          )
        ).status,
      ).toBe(200);
      expect(
        await rows(
          await t.migrator(),
          "SELECT count() AS n FROM story WHERE currentStatus.status = 'approved' GROUP ALL",
        ),
      ).toEqual([{ n: approved.length }]);
    });
  });

  describe('themes (themes plan v3)', () => {
    it('?theme= lists only the published stories that carry it; an unknown id lists them all (REQ-BRW-011)', async () => {
      const { ids } = await walk(`theme=${themeId('hope')}`);
      expect(ids).toEqual(
        latestFirst.filter((id) =>
          approved.find((s) => s.id === id)?.themes.includes('hope'),
        ),
      );
      expect(ids.length).toBeGreaterThan(0);
      expect((await walk('theme=01JBNOSUCHTHEME00000000000')).ids).toEqual(
        latestFirst,
      );
    });

    // Joel, 2026-11-21: themes stack, and a story must carry every chosen one.
    it('?theme= repeated lists only the stories with every theme, in any order; a repeat or an unknown id changes nothing (REQ-BRW-008, REQ-BRW-010, REQ-BRW-011)', async () => {
      const both = latestFirst.filter((id) => {
        const themes = approved.find((s) => s.id === id)?.themes ?? [];
        return themes.includes('hope') && themes.includes('healing');
      });
      const hope = (await walk(`theme=${themeId('hope')}`)).ids;
      const { ids } = await walk(
        `theme=${themeId('hope')}&theme=${themeId('healing')}`,
      );
      expect(ids).toEqual(both);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.length).toBeLessThan(hope.length);
      for (const query of [
        `theme=${themeId('healing')}&theme=${themeId('hope')}`,
        `theme=${themeId('hope')}&theme=${themeId('healing')}&theme=${themeId('hope')}`,
        `theme=${themeId('hope')}&theme=01JBNOSUCHTHEME00000000000&theme=${themeId('healing')}`,
      ])
        expect((await walk(query)).ids, query).toEqual(both);
    });

    it('takes at most 10 different themes (REQ-BRW-012)', async () => {
      const ten = Array.from({ length: 10 }, (_, i) => `theme=t${i}`);
      expect((await get(`/v1/stories?${ten.join('&')}`)).status).toBe(200);
      // A repeat counts once.
      expect(
        (await get(`/v1/stories?${[...ten, 'theme=t0'].join('&')}`)).status,
      ).toBe(200);
      const res = await get(`/v1/stories?${[...ten, 'theme=t10'].join('&')}`);
      expect(res.status).toBe(400);
      expect(
        ((await res.json()) as { errors: { pointer: string }[] }).errors.map(
          (e) => e.pointer,
        ),
      ).toEqual(['/theme']);
    });

    it('lists highlighted themes always, others once a published story uses them, by category with Other last (REQ-BRW-035, REQ-BRW-037, REQ-BRW-083)', async () => {
      const res = await get('/v1/themes');
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as {
        data: {
          name: string;
          themes: { id: string; name: string; highlighted: boolean }[];
        }[];
      };
      const used = new Set(approved.flatMap((s) => s.themes));
      const expected = (category: string) =>
        DATASET.themes
          .filter(
            (th) =>
              th.category === category && (th.highlighted || used.has(th.key)),
          )
          .map((th) => th.name)
          .sort((a, b) => a.localeCompare(b, 'en'));
      expect(data.map((c) => [c.name, c.themes.map((th) => th.name)])).toEqual([
        ['Feelings', expected('feelings')],
        ['Journeys', expected('journeys')],
        ['Topics', expected('topics')],
        ['Other', expected('other')],
      ]);
      // Gratitude is highlighted with no story yet: still listed.
      expect(expected('feelings')).toContain('Gratitude');
      expect(used.has('gratitude')).toBe(false);
    });
  });

  describe('GET /v1/stories/{slug}/related', () => {
    const related = async (slug: string) =>
      (await page(`/v1/stories/${slug}/related`)).data.map((c) => c.id);

    it('gives three stories, most shared themes first, then newest, never itself (REQ-BRW-089)', async () => {
      // seed_v03: healing, loss, faith, forgiveness, peace.
      const ids = await related('test-video-landscape-five-themes');
      expect(ids).toHaveLength(3);
      expect(ids).not.toContain('seed_v03');
      const v03 = approved.find((s) => s.id === 'seed_v03') as StoryFixture;
      const shared = (id: string) =>
        (approved.find((s) => s.id === id)?.themes ?? []).filter((x) =>
          v03.themes.includes(x),
        ).length;
      const expected = latestFirst
        .filter((id) => id !== 'seed_v03')
        .sort((a, b) => shared(b) - shared(a))
        .slice(0, 3);
      expect(ids).toEqual(expected);
      for (const s of unpublished) expect(ids).not.toContain(s.id);
    });

    it('fills with the newest stories when none share a theme (REQ-BRW-089)', async () => {
      expect(await related('test-video-a-theme-of-its-own')).toEqual(
        latestFirst.filter((id) => id !== 'seed_v07').slice(0, 3),
      );
    });

    it('answers 404 for an unknown or unpublished story', async () => {
      for (const slug of ['no-such-story', 'test-video-pending']) {
        const res = await get(`/v1/stories/${slug}/related`);
        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ code: 'story_not_found' });
      }
    });

    it('caches like every public query', async () => {
      const res = await get('/v1/stories/test-video-vertical-phone/related');
      const etag = res.headers.get('etag') as string;
      expect(etag).toMatch(/^W\//);
      expect(
        (
          await get('/v1/stories/test-video-vertical-phone/related', {
            'if-none-match': etag,
          })
        ).status,
      ).toBe(304);
    });
  });

  describe('GET /v1/stories/{slug}', () => {
    it('now carries the clip’s duration', async () => {
      const story = (await page(
        '/v1/stories/test-audio-with-text',
      )) as unknown as {
        media: { durationSeconds: number | null }[];
      };
      expect(story.media[0].durationSeconds).toEqual(expect.any(Number));
    });

    it('carries the transcript of the file a published story uses, and null without one; cards never carry it (REQ-TRN-012)', async () => {
      const read = async (slug: string) =>
        (await page(`/v1/stories/${slug}`)) as unknown as {
          transcript: unknown;
        };
      const v03 = approved.find((s) => s.id === 'seed_v03') as StoryFixture;
      expect(v03.media?.transcript).toBeDefined();
      // An earlier file of the same story, no longer used, with a transcript of its own.
      const migrator = await t.migrator();
      const OLD = 'trn-012-old-file';
      await run(
        migrator,
        `CREATE type::record('storyFile', $old) CONTENT {
           story: type::record('story', $story), person: type::record('user', $person),
           format: 'video', contentType: 'video/mp4', sizeBytes: 1000000, durationSeconds: 60,
           storyVersion: 1, transcript: [{ startMs: 0, text: 'An old file’s words, replaced.' }]
         } RETURN NONE`,
        { old: OLD, story: v03.id, person: v03.submitter },
      );
      try {
        expect(
          await rows(
            migrator,
            `SELECT VALUE story FROM type::record('storyFile', $old) WHERE transcript != NONE`,
            { old: OLD },
          ),
        ).toHaveLength(1);
        const shown = await read(v03.slug);
        expect(shown.transcript).toEqual(v03.media?.transcript);
        expect(JSON.stringify(shown)).not.toContain('An old file’s words');
      } finally {
        await run(migrator, `DELETE type::record('storyFile', $old)`, {
          old: OLD,
        });
      }
      // A video not transcribed (yet), and a written story.
      const v01 = approved.find((s) => s.id === 'seed_v01') as StoryFixture;
      const setTranscript = (transcript?: unknown) =>
        run(
          migrator,
          `UPDATE storyFile SET transcript = $transcript
             WHERE story = story:seed_v01 RETURN NONE`,
          { transcript },
        );
      await setTranscript(undefined);
      try {
        expect((await read(v01.slug)).transcript).toBeNull();
      } finally {
        await setTranscript(v01.media?.transcript);
      }
      const written = approved.find(
        (s) => s.format === 'written',
      ) as StoryFixture;
      expect((await read(written.slug)).transcript).toBeNull();
      // Story cards, in a list and in a search for one of the transcript's words.
      for (const path of ['/v1/stories?limit=50', '/v1/stories?q=dummy']) {
        expect(JSON.stringify(await page(path))).not.toContain('transcript');
      }
    });
  });

  describe('signed media on cards (D52)', () => {
    it('signs thumbnails and images with the story page’s MediaUrls, and gives cards no player', async () => {
      const media = signing(() => Date.UTC(2026, 9, 23, 10, 15));
      const signed = await startPublicRead(t, media);
      try {
        const cards = async (path: string) =>
          ((await (await fetch(`${signed.url}${path}`)).json()) as Page).data;
        const all = await cards('/v1/stories?limit=50');
        const v01 = all.find((c) => c.id === 'seed_v01') as Card;
        expect(v01.thumbnailUrl).toMatch(
          /^https:\/\/vz-test\.b-cdn\.net\/test-video-clip-01\/thumbnail\.jpg\?token=HS256-[^&]+&expires=\d+$/,
        );
        // The same link as the story page's: one signing function for both.
        const page = (await (
          await fetch(`${signed.url}/v1/stories/${v01.slug}`)
        ).json()) as { media: { thumbnailUrl: string }[] };
        expect(v01.thumbnailUrl).toBe(page.media[0].thumbnailUrl);
        const w01 = all.find((c) => c.id === 'seed_w01') as Card;
        expect(w01.image?.url).toMatch(
          /^https:\/\/images-test\.b-cdn\.net\/stories\/seed_w01\/[0-9a-f]{32}\.webp\?token=HS256-/,
        );
        // Audio: the site's default audio thumbnail, a custom upload in the clip's folder.
        expect(all.find((c) => c.id === 'seed_a01')?.thumbnailUrl).toMatch(
          /^https:\/\/vz-test\.b-cdn\.net\/test-video-clip-08\/thumbnail_[0-9a-f]+\.jpg\?token=HS256-/,
        );
        const related = await cards(
          '/v1/stories/test-video-vertical-phone/related',
        );
        for (const c of related.filter((x) => x.primaryFormat === 'video'))
          expect(c.thumbnailUrl).toMatch(/^https:\/\/vz-test\.b-cdn\.net\//);
        // Cards never carry a player link, a bare video id or the image's bare path.
        const text = JSON.stringify(all);
        expect(text).not.toContain('playbackUrl');
        expect(text).not.toContain('player.mediadelivery.net');
        expect(text).not.toMatch(/"test-video-clip-\d+"/);
      } finally {
        await signed.app.close();
      }
    });
  });

  describe('signed media on the story page (D52)', () => {
    /** 2026-10-23 10:15 UTC: links expire at 17:00 (6 h, rounded up to the hour). */
    const NOW = Date.UTC(2026, 9, 23, 10, 15);
    let now = NOW;
    // The dummy clips' ids aren't Bunny GUIDs, so nothing would sign their player: give one
    // story a GUID, as an upload does (a day ago: its upload link has run out). New media hides a
    // published story (media_changed) until a moderator shows it again.
    const GUID = '2c3a0a8e-7d39-4f8e-9a51-0d6c1b4a9e11';
    const v03 = approved.find((s) => s.id === 'seed_v03') as StoryFixture;
    let signed: { app: INestApplication; url: string };
    beforeAll(async () => {
      await run(
        await t.migrator(),
        `LET $old = story:seed_v03.mediaFile.*;
         CREATE type::record('storyFile', $guid) CONTENT object::extend(
           $old.{ story, person, format, contentType, sizeBytes, storyVersion, width, height,
             lengthSeconds, processing, transcript },
           { thumbnailPath: $guid + '/thumbnail.jpg', at: time::now() - 1d });
         UPDATE story:seed_v03 SET mediaFile = type::record('storyFile', $guid);`,
        { guid: GUID },
      );
      await run(
        await t.service('api_admin'),
        `CREATE storyStatusLog CONTENT {
           story: story:seed_v03, action: 'shownByModerator', by: user:seed_moderator, staffEmail: 'moderator.test@example.com'
         }`,
      );
      // One clock for the links and the answer cache, as in production.
      signed = await startPublicRead(
        t,
        signing(() => now),
        undefined,
        { now: () => now },
      );
    });
    afterAll(() => signed?.app.close());
    beforeEach(() => {
      now = NOW;
    });
    const story = (slug: string, headers: Record<string, string> = {}) =>
      fetch(`${signed.url}/v1/stories/${slug}`, { headers });

    it('signs a video’s player and thumbnail, and a written story’s image', async () => {
      const video = (await (await story(v03.slug)).json()) as {
        media: {
          playbackUrl: string;
          thumbnailUrl: string;
          captionsUrl: null;
        }[];
      };
      const [media] = video.media;
      const playback = new URL(media.playbackUrl);
      expect(playback.origin + playback.pathname).toBe(
        `https://player.mediadelivery.net/embed/786537/${GUID}`,
      );
      expect(playback.searchParams.get('token')).toMatch(/^[0-9a-f]{64}$/);
      expect(playback.searchParams.get('expires')).toBe(
        String(Date.UTC(2026, 9, 23, 17) / 1000),
      );
      const thumbnail = new URL(media.thumbnailUrl);
      expect(thumbnail.origin + thumbnail.pathname).toBe(
        `https://vz-test.b-cdn.net/${GUID}/thumbnail.jpg`,
      );
      expect(thumbnail.searchParams.get('token')).toMatch(/^HS256-/);
      expect(media.captionsUrl).toBeNull();

      const w01 = approved.find((s) => s.id === 'seed_w01') as StoryFixture;
      const written = (await (await story(w01.slug)).json()) as {
        image: { url: string };
      };
      expect(written.image.url).toMatch(
        /^https:\/\/images-test\.b-cdn\.net\/stories\/seed_w01\/[0-9a-f]{32}\.webp\?token=HS256-/,
      );
    });

    it('keeps the ETag within the hour and changes it when the links do', async () => {
      const etag = (await story(v03.slug)).headers.get('etag') as string;
      now = NOW + 30 * 60 * 1000; // 10:45, the same links
      expect((await story(v03.slug, { 'if-none-match': etag })).status).toBe(
        304,
      );
      now = NOW + 60 * 60 * 1000; // 11:15, new links
      const next = await story(v03.slug, { 'if-none-match': etag });
      expect(next.status).toBe(200);
      expect(next.headers.get('etag')).not.toBe(etag);
    });
  });

  describe('caching (D51, R13)', () => {
    it('drops a hidden story from every read once the answers in memory are 30 seconds old (REQ-BRW-047)', async () => {
      // The newest story, on every first page; hidden as a moderator hides it (a hidden
      // status entry).
      const slug = 'test-story-walking-skeleton';
      const id = 'seed_w06';
      const before = await page('/v1/stories?limit=5');
      expect(before.data.map((c) => c.id)).toContain(id);
      expect(
        (
          await page('/v1/stories/test-written-portrait-image/related')
        ).data.map((c) => c.id),
      ).toContain(id);
      await run(
        await t.service('api_admin'),
        `CREATE storyStatusLog CONTENT {
           story: type::record('story', $id), action: 'hiddenByModerator', comment: 'Checking',
           by: user:seed_moderator, staffEmail: 'moderator.test@example.com'
         }`,
        { id },
      );
      // The answer cache's one trade-off: the answers read a moment ago still show it, for up to 30 seconds.
      expect(
        (await page('/v1/stories?limit=5')).data.map((c) => c.id),
      ).toContain(id);
      passTime(30_000);
      const list = await get('/v1/stories?limit=5');
      expect(list.headers.get('cache-control')).toBe('no-store');
      expect(((await list.json()) as Page).data.map((c) => c.id)).not.toContain(
        id,
      );
      expect(
        (await page('/v1/stories?q=skeleton')).data.map((c) => c.id),
      ).not.toContain(id);
      expect(
        (
          await page('/v1/stories/test-written-portrait-image/related')
        ).data.map((c) => c.id),
      ).not.toContain(id);
      for (const path of [
        `/v1/stories/${slug}`,
        `/v1/stories/${slug}/related`,
      ]) {
        const res = await get(path);
        expect(res.status).toBe(404);
        expect(res.headers.get('cache-control')).toBe('no-store');
      }
    });
  });
});
