// A stand-in api-public-read for the e2e tests: the dev seed's story, a story with long
// unbroken words (overflow check), a long written story (the "Continue reading" preview),
// video, audio and image stories with stub media, 48 generated browse stories (every kind and
// shape), the list, related and themes endpoints (step 6a's contract, cursors bound to
// the filters), test-only stories for the hide, withdrawal, card playback and hearts tests, a 503 for
// "down" and 404 problems for anything else.
//
// One process, four ports, for the web servers in playwright.config.ts:
// - STUB_PORT: dev as it is today;
// - STUB_LIVE_PORT: the same stories, as at Go live (indexing.e2e.ts);
// - STUB_DOWN_PORT: api-public-read down, every request answers 503;
// - STUB_CACHED_PORT: dev's stories, for the server that keeps saved pages (page-cache.e2e.ts),
//   which can be made to fail (`POST /__test/fail`, `/__test/recover`) like api-public-read down;
// - STUB_SLOW_PORT: dev, but each site video's answer waits until the test releases its key
//   (`POST /__test/release-site-video/{key}`; site-videos.e2e.ts: the page doesn't wait for it).
//
// On every port, a story search whose words end in ` held-{key}` waits until the test releases
// the key (`POST /__test/release-search/{key}`; `GET /__test/held-searches` lists the keys
// waiting), then answers for the words without that ending, or 503 when released with `?fail`
// (request-events.e2e.ts: two searches kept in flight together).
//
// The legal routes (plan 4e) serve the four texts' versions from legal-fixtures.mjs (version 0 is
// the database's seed, with a few later versions so redlines and "Previous versions" show), on
// every port that answers: `/v1/legal/documents/{document}` and `…/versions/{version}`.
//
// The founder's videos (`/v1/site-videos/founder-intro` and `/next-steps`) are set on the dev
// port and not on the Go live port (404), so About's and Next Steps' players and their
// placeholders are all seen.
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { LEGAL_VERSIONS } from './legal-fixtures.mjs';

const port = Number(process.env.STUB_PORT ?? 4310);
const livePort = Number(process.env.STUB_LIVE_PORT ?? 4311);
const downPort = Number(process.env.STUB_DOWN_PORT ?? 4312);
const slowPort = Number(process.env.STUB_SLOW_PORT ?? 4314);
const cachedPort = Number(process.env.STUB_CACHED_PORT ?? 4315);
const base = {
  bylineName: 'Test Person',
  primaryFormat: 'written',
  media: [],
  image: null,
  transcript: null,
  themes: [],
  publishedAt: '2026-10-21T20:00:00Z',
  version: 1,
};
const stories = {
  'test-story-walking-skeleton': {
    ...base,
    id: 'dev_seed',
    slug: 'test-story-walking-skeleton',
    title: 'Test story: the walking skeleton',
    description:
      'Placeholder content for the development site. This is not a real testimony.',
    body: 'This is test text, written to check that a published story travels from the database through api-public-read to the page. Nobody shared this story and nothing in it happened. Real stories arrive with the first submissions.',
  },
  'long-words': {
    ...base,
    id: 'long',
    slug: 'long-words',
    title:
      'Supercalifragilisticexpialidociouslyunbreakablelongtitleword and more',
    description:
      'A description with averyveryverylongunbrokenwordthatmustwrapnicelyonsmallphones.',
    body: 'Paragraph one.\n\nhttps://example.com/a/very/long/unbroken/url/that/must/not/push/the/page/sideways/on/a/small/phone',
    themes: [
      { id: 'doubt', name: 'Doubt' },
      { id: 'healing', name: 'Healing' },
    ],
  },
};

// About 2,000 characters in five paragraphs, so the preview (about 600) cuts inside the second.
const LONG_PARAGRAPHS = [
  'This is test text for a long written story. ' +
    'It goes on for a while, sentence after sentence. '.repeat(7),
  'The second paragraph is where the preview stops. ' +
    'Each sentence here is placeholder text and nothing more. '.repeat(6),
  'A third paragraph, hidden until the reader asks for it. ' +
    'Still more placeholder words. '.repeat(6),
  'A fourth paragraph with a long link: https://example.com/a/very/long/unbroken/url/that/must/not/push/the/page/sideways',
  'The last sentence of the long test story.',
].map((p) => p.trim());
stories['long-story'] = {
  ...base,
  id: 'long_story',
  slug: 'long-story',
  title: 'Test story: a long written story',
  description:
    'Placeholder text to check the preview and the Continue reading button.',
  body: LONG_PARAGRAPHS.join('\n\n'),
};

// Media: signed-looking links to this stub, which plays the part of Bunny's player and
// the images CDN. Shapes: a tall phone video, a wide image beyond the card clamp, and audio.
const stub = `http://127.0.0.1:${port}`;
const playback = (id) => `${stub}/embed/1/${id}?token=stub&expires=4102444800`;
const mediaItem = (over) => ({
  format: 'video',
  thumbnailUrl: null,
  width: null,
  height: null,
  captionsUrl: null,
  durationSeconds: 12,
  ...over,
});
stories['video-story'] = {
  ...base,
  id: 'video_story',
  slug: 'video-story',
  primaryFormat: 'video',
  title: 'Test story: a tall video',
  description: 'Placeholder video story (9:16).',
  body: null,
  media: [
    mediaItem({
      playbackUrl: playback('b8a77258-abfd-469d-ba63-9b89b62fcce6'),
      width: 360,
      height: 640,
    }),
  ],
};
stories['audio-story'] = {
  ...base,
  id: 'audio_story',
  slug: 'audio-story',
  primaryFormat: 'audio',
  title: 'Test story: audio',
  description: 'Placeholder audio story.',
  body: null,
  media: [
    // The person's own picture as its thumbnail: its size is the story's (Joel, 2026-10-24).
    mediaItem({
      format: 'audio',
      playbackUrl: playback('5f801563-6d21-40cf-b76e-48712e3eeda6'),
      thumbnailUrl: `${stub}/media/1080x1350.svg?token=HS256-stub&expires=4102444800`,
      width: 1080,
      height: 1350,
    }),
  ],
};
stories['image-story'] = {
  ...base,
  id: 'image_story',
  slug: 'image-story',
  title: 'Test story: a wide image',
  description: 'Placeholder written story with a 2.5:1 image.',
  body: 'A short placeholder text under the image.',
  image: {
    url: `${stub}/images/wide.svg?token=HS256-stub&expires=4102444800`,
    width: 1600,
    height: 640,
  },
};

// The themes (apps/dev-seed's catalogue, themes plan v3) and 48 generated published stories,
// newest first: every kind (video, audio, written with and without an image) and shape, from 1:3
// (beyond the card clamp) to 2.5:1, with short and long titles and excerpts. Topics' themes and
// Feelings' Hope are highlighted (Topics has a one-letter A); Gratitude is highlighted with no story (still listed).
// Ids are short words here (the real ones are ULIDs); `?theme=` takes either.
const CATEGORIES = [
  { id: 'topics', name: 'Topics' },
  { id: 'journeys', name: 'Journeys' },
  { id: 'feelings', name: 'Feelings' },
  { id: 'other', name: 'Other' },
];
const THEMES = [
  ['healing', 'Healing', 'topics', true],
  ['addiction', 'Addiction', 'topics', true],
  ['loss', 'Loss', 'topics', true],
  ['depression', 'Depression', 'topics', true],
  ['relationships', 'Relationships', 'topics', true],
  ['loneliness', 'Loneliness', 'topics', true],
  ['illness', 'Illness', 'topics', true],
  ['parenting', 'Parenting', 'topics', true],
  ['faith', 'Faith', 'journeys', false],
  ['answered_prayers', 'Answered prayers', 'journeys', false],
  ['forgiveness', 'Forgiveness', 'journeys', false],
  ['salvation', 'Salvation', 'journeys', false],
  ['doubt', 'Doubt', 'journeys', false],
  ['hope', 'Hope', 'feelings', true],
  ['peace', 'Peace', 'feelings', false],
  ['grief', 'Grief', 'feelings', false],
  ['joy', 'Joy', 'feelings', false],
  ['gratitude', 'Gratitude', 'feelings', true],
  ['waiting', 'Waiting', 'other', false],
  // One letter: its pill must still be a 44 px target (appended, so the stories' themes above,
  // picked by position, don't move).
  ['a', 'A', 'topics', true],
].map(([id, name, category, highlighted]) => ({
  id,
  name,
  category,
  highlighted,
}));
const ref = (id) => {
  const { name } = THEMES.find((t) => t.id === id);
  return { id, name };
};
const KINDS = [
  { format: 'video', w: 360, h: 640 },
  { format: 'written' },
  { format: 'video', w: 1920, h: 1080 },
  { format: 'audio' },
  { format: 'written', image: [1200, 800] },
  { format: 'video', w: 1080, h: 1080 },
  { format: 'written' },
  { format: 'video', w: 1080, h: 1350 },
  { format: 'written', image: [1600, 640] },
  { format: 'video', w: 300, h: 900 },
  { format: 'audio' },
  { format: 'written', image: [900, 1200] },
];
const NAMES = [
  'Test Person',
  'Dummy Teller',
  null,
  'Sample Name',
  'Placeholder Friend',
];
const EXCERPTS = [
  'Dummy text for a browse card.',
  'Placeholder words that run a little longer, to give this card a second line of excerpt at most widths.',
  'This excerpt is long on purpose. It is placeholder text that fills most of the 240 characters a card excerpt may have, so the card is clamped to three lines and the masonry has to predict a tall text block correctly.',
];
const sized = (w, h) =>
  `${stub}/media/${w}x${h}.svg?token=HS256-stub&expires=4102444800`;
for (let i = 0; i < 48; i++) {
  const kind = KINDS[i % KINDS.length];
  const n = String(i + 1).padStart(2, '0');
  const themeIds = [
    THEMES[i % 8].id,
    ...(i % 3 === 0 ? [THEMES[8 + (i % 5)].id] : []),
    ...(i % 4 === 0 ? [THEMES[13 + ((i / 4) % 4)].id] : []),
  ];
  const day = new Date(Date.UTC(2026, 9, 20) - i * 86_400_000);
  const slug = `browse-test-${n}`;
  stories[slug] = {
    ...base,
    id: `browse_${n}`,
    slug,
    bylineName: NAMES[i % NAMES.length],
    primaryFormat: kind.format,
    title:
      i % 5 === 2
        ? `Browse test story ${n}: a much longer title that wraps over more than one line`
        : `Browse test story ${n}`,
    description: EXCERPTS[i % 3],
    body:
      kind.format === 'written'
        ? 'Placeholder text for a generated written story. '
            .repeat(10 + (i % 5) * 12)
            .trim()
        : i % 2
          ? 'Placeholder words under a generated clip.'
          : null,
    themes: themeIds.map(ref),
    publishedAt: day.toISOString().replace('.000', ''),
    media:
      kind.format === 'written'
        ? []
        : [
            mediaItem({
              format: kind.format,
              playbackUrl: playback(`00000000-0000-4000-8000-0000000000${n}`),
              // Audio: the site's default audio thumbnail, 1280 x 720.
              thumbnailUrl: sized(kind.w ?? 1280, kind.h ?? 720),
              width: kind.w ?? 1280,
              height: kind.h ?? 720,
              durationSeconds: 15 + i * 7,
            }),
          ],
    image: kind.image
      ? {
          url: sized(...kind.image),
          width: kind.image[0],
          height: kind.image[1],
        }
      : null,
  };
}

// Test hooks for "a hidden story disappears on the next server render": POST /__test/hide?slug=
// and /__test/show?slug= withdraw a story from that port's API (every route: the list, related
// lists and the story itself, which then answers 404) or bring it back. Each port keeps its own
// set, so the live server's withdrawal test (freshness.e2e.ts) never touches the dev server's.
// On dev (pages.e2e.ts): each run makes its own story (POST /__test/story, `hide-test-…`),
// listed only under `theme=hide_test`, so no two tests (or repeats) ever hide the same one.
// Nothing else lists them.
const HIDE_TEST = 'hide_test';
const hiddenOn = {
  dev: new Set(),
  live: new Set(),
  down: new Set(),
  cached: new Set(),
};
// The ports answering 503 to everything but these hooks until recovered (page-cache.e2e.ts):
// `POST /__test/fail` as if api-public-read were down, `POST /__test/fail?restarting` with the
// API's own `503 service_restarting` while the database restarts.
const failing = new Map();
const hideStory = (slug) => {
  stories[slug] = {
    ...base,
    id: slug.replaceAll('-', '_'),
    slug,
    title: `Hide test story ${slug}`,
    description: 'Dummy story for the hide test.',
    body: 'Placeholder text.',
    themes: [{ id: HIDE_TEST, name: 'Hide test' }],
    publishedAt: '2026-10-22T20:00:00Z',
  };
};

// Card playback (card-playback.e2e.ts): stories listed only under `theme=play_test`. Each card
// plays from its media area; "gone" answers 404 and "down" 503 when the player is asked for.
const PLAY_TEST = 'play_test';
const playTheme = { id: PLAY_TEST, name: 'Play test' };
const playStory = (slug, over) => {
  stories[slug] = {
    ...base,
    id: slug.replaceAll('-', '_'),
    slug,
    description: 'Placeholder story for the card playback tests.',
    body: null,
    themes: [playTheme],
    publishedAt: '2026-10-22T19:00:00Z',
    ...over,
  };
};
// Audio: the site's default audio thumbnail and its size, 1280 x 720.
const clip = (format, id, w = 1280, h = 720) => [
  mediaItem({
    format,
    playbackUrl: playback(id),
    thumbnailUrl: sized(w, h),
    width: w,
    height: h,
  }),
];
playStory('play-test-video', {
  primaryFormat: 'video',
  title: 'Play test: a wide video',
  media: clip('video', '11111111-1111-4111-8111-111111111111', 1920, 1080),
});
playStory('play-test-audio', {
  primaryFormat: 'audio',
  title: 'Play test: audio',
  media: clip('audio', '22222222-2222-4222-8222-222222222222'),
});
playStory('play-test-written', {
  title: 'Play test: written',
  body: 'Placeholder text for a written story in the playback tests.',
});
playStory('play-test-gone', {
  primaryFormat: 'video',
  title: 'Play test: a story that has gone',
  media: clip('video', '33333333-3333-4333-8333-333333333333', 1080, 1080),
});
playStory('play-test-down', {
  primaryFormat: 'video',
  title: 'Play test: the API is down',
  media: clip('video', '44444444-4444-4444-8444-444444444444', 1080, 1350),
});
playStory('play-test-restarting', {
  primaryFormat: 'video',
  title: 'Play test: the database is restarting',
  media: clip('video', '45454545-4545-4545-8545-454545454545', 1920, 1080),
});
// Prefetch check (card-playback.e2e.ts): each run makes its own video story (POST /__test/story,
// `prefetch-test-…`), listed only under `theme=prefetch_test`, so no two tests (or repeats) ever
// share its read count. GET /__test/reads?slug= says how often its story was read.
const PREFETCH_TEST = 'prefetch_test';
const prefetchStory = (slug) => {
  // A UUID-shaped media id of the story's own (the player's links name it).
  const h = createHash('sha256').update(slug).digest('hex');
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  playStory(slug, {
    primaryFormat: 'video',
    title: `Prefetch test ${slug}`,
    themes: [{ id: PREFETCH_TEST, name: 'Prefetch test' }],
    media: clip('video', id, 1920, 1080),
  });
};
// Links that expire (card-playback.e2e.ts): each run makes its own video story (POST
// /__test/story, `expiry-test-…`), listed nowhere, whose player link is signed when the story is
// read and lasts 6 hours, as Bunny's do (listed only under `theme=expiry_test`). POST /__test/sign-later?slug=&hours= moves its signing
// clock on, to match a browser clock the test moved on.
const EXPIRY_TEST = 'expiry_test';
const EXPIRY_HOURS = 6;
const signedLater = new Map();
const expiryStory = (slug) => {
  const h = createHash('sha256').update(slug).digest('hex');
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  playStory(slug, {
    primaryFormat: 'video',
    title: `Expiry test ${slug}`,
    themes: [{ id: EXPIRY_TEST, name: 'Expiry test' }],
  });
  Object.defineProperty(stories[slug], 'media', {
    enumerable: true,
    get: () => {
      const now = Date.now() + (signedLater.get(slug) ?? 0);
      const expires = Math.floor(now / 1000) + EXPIRY_HOURS * 3600;
      return [
        mediaItem({
          format: 'video',
          playbackUrl: `${stub}/embed/1/${id}?token=stub&expires=${expires}`,
          thumbnailUrl: sized(1920, 1080),
          width: 1920,
          height: 1080,
        }),
      ];
    },
  });
};
// The NEW badge (new-badge.e2e.ts): stories listed only under `theme=new_test`, dated around
// the e2e servers' pinned clock (E2E_NOW in servers.ts, 2026-10-25T12:00:00Z). New means less
// than 7 days old, so exactly 7 days isn't, and one second less is.
const NEW_TEST = 'new_test';
for (const [slug, title, format, publishedAt] of [
  ['new-test-2-days', 'New test: 2 days old', 'video', '2026-10-23T12:00:00Z'],
  [
    'new-test-under-7-days',
    'New test: 1 second under 7 days old',
    'written',
    '2026-10-18T12:00:01Z',
  ],
  [
    'new-test-7-days',
    'New test: exactly 7 days old',
    'audio',
    '2026-10-18T12:00:00Z',
  ],
  [
    'new-test-8-days',
    'New test: 8 days old',
    'written',
    '2026-10-17T12:00:00Z',
  ],
]) {
  playStory(slug, {
    primaryFormat: format,
    title,
    description: 'Placeholder story for the NEW badge tests.',
    themes: [{ id: NEW_TEST, name: 'New test' }],
    publishedAt,
    ...(format === 'written'
      ? { body: 'Placeholder text for the NEW badge tests.' }
      : {
          media: clip(
            format,
            `66666666-6666-4666-8666-${slug === 'new-test-2-days' ? '000000000002' : '000000000007'}`,
          ),
        }),
  });
}
const reads = new Map();
/** A test's own stories (`hide-test-…`) that can't be read until it says so, on every port. */
const storiesDown = new Set();

/** Listed (as cards) but not readable: the story was hidden, or the API is failing. */
const UNREADABLE = {
  'play-test-gone': 404,
  'play-test-down': 503,
  'play-test-restarting': 'restarting',
};
/** A heart on this id makes the cards-by-id lookup answer that the database is restarting. */
const RESTARTING_ID = 'restarting_test';

// Hearts (favourites.e2e.ts): a story per behaviour device to heart, listed only under
// `theme=heart_test`. A test that hides a story makes its own first (POST /__test/story), listed
// nowhere, so no two tests (or repeats) ever share one.
const HEART_TEST = 'heart_test';
const HEART_TMP = 'heart_tmp';
for (const name of ['phone-320', 'desktop-1280']) {
  const slug = `heart-test-${name}`;
  stories[slug] = {
    ...base,
    id: slug.replaceAll('-', '_'),
    slug,
    title: `Heart test story (${name})`,
    description: 'Dummy story for the hearts test.',
    body: 'Placeholder text.',
    themes: [{ id: HEART_TEST, name: 'Heart test' }],
    publishedAt: '2026-10-22T20:00:00Z',
  };
}

// Related previews' shapes (card-playback.e2e.ts): `aspect-test`'s related stories are a 3:4 written
// picture, a 9:16 video and a 16:9 video, each at its own shape. Test-themed stories' related
// lists hold only stories with the same test theme.
const ASPECT_TEST = 'aspect-test';
const aspectTheme = { id: 'aspect_test', name: 'Aspect test' };
const aspectStory = (slug, over) => {
  stories[slug] = {
    ...base,
    id: slug.replaceAll('-', '_'),
    slug,
    description: 'Placeholder story for the related previews test.',
    body: null,
    themes: [aspectTheme],
    ...over,
  };
};
aspectStory(ASPECT_TEST, {
  title: 'Aspect test: the story',
  body: 'Placeholder text above the related stories.',
  publishedAt: '2026-10-22T18:00:00Z',
});
aspectStory('aspect-test-portrait', {
  title: 'Aspect test: a 3:4 picture',
  body: 'Placeholder text for a written story with a portrait picture.',
  image: {
    url: sized(900, 1200),
    width: 900,
    height: 1200,
  },
  publishedAt: '2026-10-22T17:00:00Z',
});
aspectStory('aspect-test-vertical', {
  primaryFormat: 'video',
  title: 'Aspect test: a 9:16 video',
  media: clip('video', '55555555-5555-4555-8555-555555555555', 360, 640),
  publishedAt: '2026-10-22T16:00:00Z',
});
aspectStory('aspect-test-landscape', {
  primaryFormat: 'video',
  title: 'Aspect test: a 16:9 video',
  media: clip('video', '66666666-6666-4666-8666-666666666666', 1920, 1080),
  publishedAt: '2026-10-22T15:00:00Z',
});

// The masonry's first paint never overlaps (masonry.e2e.ts): cards whose text sits on the edge
// of a line (Codex review of #163: this one was predicted 2 px short at 688 px), emoji,
// right-to-left text, em spaces and soft hyphens, with cards below each of them. Listed only
// under `theme=masonry_test`.
const masonryTheme = { id: 'masonry_test', name: 'Masonry test' };
for (const [i, [title, description, format]] of [
  [
    'My testimony',
    'Test testimony of transformation Test testimony of transformation',
  ],
  [
    'Praise 🙏🏽✨ for every 🎉 answered prayer ❤️‍🔥',
    '🙏🏽🙏🏽🙏🏽 ✨✨ Joy 🎉🎉🎉🎉 and hope 🌅🌅 after the storm 🌧️🌈 👨‍👩‍👧‍👦👨‍👩‍👧‍👦',
  ],
  [
    'شهادتي: الرجاء بعد الألم ﷽',
    '﷽ ﷺ كان الطريق طويلا، ولكن الله كان أمينا في كل يوم من أيام حياتي ﷲ ﷻ',
  ],
  ['My testimony', 'Test testimony of transformation', 'video'],
  ['Test testimony of transformation', 'My testimony'],
  ['My testimony, spoken', 'Test testimony of transformation', 'audio'],
  ['My testimony', 'Test testimony of transformation Test testimony'],
  ['A testimony', 'Test testimony of transformation', 'video'],
  // Codex review of #163, round 2: spaces other than U+0020 and soft hyphens wrap differently.
  [Array(25).fill('i').join('\u2003'), 'Spaced\u2003with\u2003em\u2003spaces'],
  [
    'Soft\u00ADhyphen\u00ADated',
    'Ex\u00ADtra\u00ADor\u00ADdi\u00ADnary trans\u00ADfor\u00ADma\u00ADtion, un\u00ADder\u00ADstand\u00ADing and re\u00ADcon\u00ADcil\u00ADi\u00ADa\u00ADtion with every\u00ADone',
  ],
].entries()) {
  const slug = `masonry-test-${i + 1}`;
  stories[slug] = {
    ...base,
    id: slug.replaceAll('-', '_'),
    slug,
    primaryFormat: format ?? 'written',
    title,
    description,
    body: 'Placeholder text for the masonry test.',
    media: format
      ? clip(format, `77777777-7777-4777-8777-00000000000${i + 1}`)
      : [],
    themes: [masonryTheme],
    publishedAt: `2026-10-22T1${9 - i}:00:00Z`,
  };
}

// More stories than a URL's page count can rebuild (pages.e2e.ts): 170, 10 pages of 15 and
// 20 past them. Listed only under `theme=many_test`, so the other counts stay as they are.
const MANY_TEST = 'many_test';
const manyTheme = { id: MANY_TEST, name: 'Many stories test' };
for (let i = 1; i <= 170; i++) {
  const slug = `many-test-${i}`;
  stories[slug] = {
    ...base,
    id: slug.replaceAll('-', '_'),
    slug,
    title: `Many stories test ${i}`,
    description: 'Dummy story, one of many.',
    body: 'Placeholder text.',
    themes: [manyTheme],
    // Newest first: story 1 is the newest.
    publishedAt: new Date(Date.UTC(2026, 9, 20) - i * 60_000)
      .toISOString()
      .replace('.000', ''),
  };
}

// The story page's transcript (transcript.e2e.ts, REQ-TRN-014): a wide video and an audio story
// whose files have transcripts, listed only under `theme=transcript_test`. The video's
// paragraphs reach past an hour, for the times' h:mm:ss.
const TRANSCRIPT_TEST = 'transcript_test';
const transcriptTheme = { id: TRANSCRIPT_TEST, name: 'Transcript test' };
const words = (n) =>
  'Placeholder words of a made-up transcript, said by nobody. '
    .repeat(n)
    .trim();
playStory('transcript-video', {
  primaryFormat: 'video',
  title: 'Transcript test: a wide video',
  themes: [transcriptTheme],
  media: [
    {
      ...clip('video', '88888888-8888-4888-8888-000000000001', 1920, 1080)[0],
      durationSeconds: 3800,
    },
  ],
  transcript: [
    [0, 'The first paragraph starts at the very beginning.'],
    [5200, `The second paragraph starts five seconds in. ${words(3)}`],
    [10400, `The third paragraph starts after ten seconds. ${words(4)}`],
    [65000, `A paragraph after a minute. ${words(5)}`],
    [600000, `A paragraph after ten minutes. ${words(5)}`],
    [1800000, `A paragraph after half an hour. ${words(5)}`],
    [3599000, `A paragraph a second before the hour. ${words(5)}`],
    [3725000, 'The last paragraph, after an hour and two minutes.'],
  ].map(([startMs, text]) => ({ startMs, text })),
});
playStory('transcript-audio', {
  primaryFormat: 'audio',
  title: 'Transcript test: audio',
  themes: [transcriptTheme],
  media: clip('audio', '88888888-8888-4888-8888-000000000002'),
  transcript: [
    { startMs: 0, text: 'An audio story’s transcript, first paragraph.' },
    { startMs: 7000, text: 'Its second paragraph.' },
  ],
});

const TEST_THEMES = [
  aspectTheme.id,
  masonryTheme.id,
  HIDE_TEST,
  PLAY_TEST,
  PREFETCH_TEST,
  HEART_TEST,
  HEART_TMP,
  NEW_TEST,
  TRANSCRIPT_TEST,
  MANY_TEST,
  EXPIRY_TEST,
];
const testThemeOf = (s) =>
  s.themes.find((t) => TEST_THEMES.includes(t.id))?.id ?? null;

// A story whose related list can't load (503): its page still shows (pages.e2e.ts). Listed
// nowhere, so the browse counts stay as they are.
const RELATED_DOWN = 'related-down';
stories[RELATED_DOWN] = {
  ...base,
  id: 'related_down',
  slug: RELATED_DOWN,
  title: 'Test story: related stories can’t load',
  description: 'Dummy story whose related list fails.',
  body: 'Placeholder text.',
};
const unlisted = (s) => testThemeOf(s) !== null || s.slug === RELATED_DOWN;

// The live server's withdrawal test (freshness.e2e.ts): the newest story, so it's on home, in
// the sitemap and in other stories' related lists. Only the live port has it, so the dev
// server's counts and newest stories stay as they are.
const WITHDRAWN = 'withdrawal-test';
stories[WITHDRAWN] = {
  ...base,
  id: 'withdrawal_test',
  slug: WITHDRAWN,
  title: 'Withdrawal test story',
  description: 'Dummy story that its teller withdraws during the test.',
  body: 'Withdrawal test testimony text: this sentence must vanish once the story is withdrawn.',
  publishedAt: '2026-10-23T20:00:00Z',
};

/** `StorySummary` (libs/contracts): a card, never a player link. */
function summaryOf(s) {
  const media = s.media?.[0];
  return {
    id: s.id,
    slug: s.slug,
    title: s.title,
    excerpt: (s.description || s.body || '').slice(0, 240),
    bylineName: s.bylineName,
    primaryFormat: s.primaryFormat,
    durationSeconds: media?.durationSeconds ?? null,
    thumbnailUrl: media?.thumbnailUrl ?? null,
    thumbnailWidth: media?.width ?? null,
    thumbnailHeight: media?.height ?? null,
    image: s.image,
    textLength: (s.body ?? '').length,
    themes: s.themes.map(({ id, name }) => ({ id, name })),
    publishedAt: s.publishedAt,
  };
}
const published = (mode) =>
  Object.values(stories)
    .filter((s) => onPort(mode, s))
    .sort(
      (a, b) =>
        b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id),
    );

function json(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type });
  res.end(JSON.stringify(body));
}
const problem = (res, status, code) =>
  json(
    res,
    status,
    { type: 'about:blank', title: code, status, code },
    'application/problem+json',
  );

/**
 * `GET /v1/legal/documents/{document}` (the latest with its words, and every version, newest
 * first) and `…/versions/{version}` (plan 4e).
 */
function legal(url, res) {
  const [, document, rest] =
    /^\/v1\/legal\/documents\/([^/]+)(\/.*)?$/.exec(url.pathname) ?? [];
  const versions = document && LEGAL_VERSIONS[document];
  if (!versions) return problem(res, 404, 'not_found');
  const latest = versions.length - 1;
  if (!rest) {
    return json(res, 200, {
      document,
      latest: { version: latest, ...versions[latest] },
      versions: versions
        .map((v, version) => ({ version, releaseDate: v.releaseDate }))
        .reverse(),
    });
  }
  const n = /^\/versions\/(0|[1-9][0-9]{0,8})$/.exec(rest)?.[1];
  const v = n === undefined ? undefined : versions[Number(n)];
  if (!v) return problem(res, 404, 'not_found');
  return json(res, 200, {
    document,
    version: Number(n),
    ...v,
    latest: Number(n) === latest,
  });
}

/**
 * The database restarting (SurrealDB on Spot): the API's own `503 service_restarting`, with
 * 61 seconds to wait, so the page's countdown shows "about 2 minutes" and then "about 1 minute"
 * (restarting.e2e.ts).
 */
function restarting(res) {
  res.writeHead(503, {
    'content-type': 'application/problem+json',
    'retry-after': '61',
    'cache-control': 'no-store',
  });
  res.end(
    JSON.stringify({
      type: 'about:blank',
      title: 'Service restarting',
      status: 503,
      code: 'service_restarting',
      detail:
        'Our compute is currently restarting. Please try again in a few minutes.',
      restartingSince: '2026-11-07T12:00:00.000Z',
      retryAfterSeconds: 61,
    }),
  );
}

/** Whether the API on this port has the story at all (withdrawn ones answer 404). */
const onPort = (mode, s) =>
  (s.slug !== WITHDRAWN || mode === 'live') && !hiddenOn[mode].has(s.slug);

/** GET /v1/stories: theme (repeated), format, q, sort, limit, cursor (bound to the filters). */
function listStories(mode, url, res) {
  const p = url.searchParams;
  // Cards by id (hearts kept on a device, M2): the public stories among them, newest first,
  // listed or not; on their own, 1 to 50.
  const ids = p.getAll('id');
  if (ids.length) {
    if (
      ids.length > 50 ||
      !ids.every((id) => /^[A-Za-z0-9_]{1,64}$/.test(id)) ||
      [...p.keys()].some((k) => k !== 'id')
    )
      return problem(res, 400, 'validation_failed');
    if (ids.includes(RESTARTING_ID)) return restarting(res);
    const asked = new Set(ids);
    return json(res, 200, {
      data: published(mode)
        .filter((s) => asked.has(s.id))
        .map(summaryOf),
      nextCursor: null,
    });
  }
  const q = (p.get('q')?.toLowerCase() ?? '').replace(HELD_SEARCH, '');
  // Themes stack: a story must carry every one; at most 10, order and repeats don't
  // matter. An id that isn't a theme filters nothing.
  const asked = [...new Set(p.getAll('theme'))].sort();
  if (asked.length > 10) return problem(res, 400, 'validation_failed');
  const themes = asked.filter(
    (id) => THEMES.some((t) => t.id === id) || TEST_THEMES.includes(id),
  );
  const format = p.get('format');
  const sort = p.get('sort') ?? (q ? 'relevance' : 'latest');
  const limit = Number(p.get('limit') ?? 20);
  const key = JSON.stringify([q, asked, format, sort]);
  let offset = 0;
  if (p.get('cursor')) {
    try {
      const c = JSON.parse(
        Buffer.from(p.get('cursor'), 'base64url').toString(),
      );
      if (c.k !== key) return problem(res, 400, 'invalid_cursor');
      offset = c.o;
    } catch {
      return problem(res, 400, 'invalid_cursor');
    }
  }
  let list = published(mode).filter(
    (s) =>
      s.slug !== RELATED_DOWN &&
      (testThemeOf(s) === null || themes.includes(testThemeOf(s))) &&
      themes.every((id) => s.themes.some((x) => x.id === id)) &&
      (!format || s.primaryFormat === format) &&
      (!q ||
        `${s.title} ${s.description} ${s.body ?? ''}`
          .toLowerCase()
          .includes(q)),
  );
  if (sort === 'oldest') list = list.reverse();
  // Best match: the stories with the words most often first; ties stay newest first.
  if (sort === 'relevance' && q) {
    const uses = (s) =>
      `${s.title} ${s.description} ${s.body ?? ''}`.toLowerCase().split(q)
        .length;
    list.sort((a, b) => uses(b) - uses(a));
  }
  const data = list.slice(offset, offset + limit).map(summaryOf);
  const next = offset + limit < list.length;
  json(res, 200, {
    data,
    nextCursor: next
      ? Buffer.from(JSON.stringify({ k: key, o: offset + limit })).toString(
          'base64url',
        )
      : null,
  });
}

/** GET /v1/stories/{slug}/related: 3 cards, the most shared themes first, then the newest. */
function related(mode, slug, res) {
  const story = stories[slug];
  if (!story || !onPort(mode, story))
    return problem(res, 404, 'story_not_found');
  if (slug === RELATED_DOWN) return problem(res, 503, 'unavailable');
  const own = testThemeOf(story);
  const others = published(mode).filter(
    (s) => s.slug !== slug && (own ? testThemeOf(s) === own : !unlisted(s)),
  );
  const sharedWith = (s) =>
    s.themes.filter((t) => story.themes.some((x) => x.id === t.id)).length;
  // Stable: equal counts stay newest first.
  const picked = [...others]
    .sort((a, b) => sharedWith(b) - sharedWith(a))
    .slice(0, 3);
  json(res, 200, { data: picked.map(summaryOf) });
}

/**
 * GET /v1/themes: by category, A–Z with Other last; highlighted themes always, the others once
 * a story listed on this port uses them (themes plan v3).
 */
function listThemes(mode, res) {
  const used = new Set(
    published(mode)
      .filter((s) => !unlisted(s))
      .flatMap((s) => s.themes.map((t) => t.id)),
  );
  const byName = (a, b) => a.name.localeCompare(b.name);
  const data = [...CATEGORIES]
    .sort(
      (a, b) =>
        Number(a.id === 'other') - Number(b.id === 'other') || byName(a, b),
    )
    .map((c) => ({
      ...c,
      themes: THEMES.filter(
        (t) => t.category === c.id && (t.highlighted || used.has(t.id)),
      )
        .sort(byName)
        .map(({ id, name, highlighted }) => ({ id, name, highlighted })),
    }))
    .filter((c) => c.themes.length > 0);
  json(res, 200, { data });
}

const WIDE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="640" viewBox="0 0 1600 640">' +
  '<rect width="1600" height="640" fill="#336"/><text x="40" y="340" font-size="64" fill="#fff">DEV TEST 2.5:1</text></svg>';
// A stand-in for Bunny's player: its 44 px button proves nothing about the real one. The real
// player's control sizes are checked on dev (apps/dev-seed/behavioural/media.behaviour.ts).
// It speaks Player.js as the real one does (checked on dev, 12 December 2026): it says `ready`
// when loaded and again when asked (`addEventListener` `ready`), takes `setCurrentTime` and
// `play` (which sends a `timeupdate` at once), and sends `timeupdate` to each listener asked
// for. Tests read what it received (`window.received`) and move its time (`window.emitTime(s)`).
const PLAYER_SCRIPT = `
var received = [], listeners = {}, time = 0;
function post(event, value, listener) {
  parent.postMessage(JSON.stringify({ context: 'player.js', version: '0.0.11', event: event,
    value: value, listener: listener }), '*');
}
function ready() { post('ready', { src: location.href, events: ['ready', 'timeupdate'],
  methods: ['play', 'setCurrentTime', 'addEventListener'] }, listeners.ready); }
window.received = received;
window.emitTime = function (seconds) {
  time = seconds;
  (listeners.timeupdate || []).forEach(function (id) {
    post('timeupdate', { seconds: seconds, duration: 3800 }, id);
  });
};
addEventListener('message', function (e) {
  var m;
  try { m = JSON.parse(e.data); } catch (err) { return; }
  if (!m || m.context !== 'player.js') return;
  received.push(m);
  if (m.method === 'addEventListener' && m.value === 'ready') { listeners.ready = m.listener; ready(); }
  else if (m.method === 'addEventListener') (listeners[m.value] = listeners[m.value] || []).push(m.listener);
  else if (m.method === 'setCurrentTime') time = m.value;
  else if (m.method === 'play') window.emitTime(time);
});
ready();`;
const PLAYER_HTML =
  '<!doctype html><title>Stub player</title><body style="margin:0;background:#000;color:#fff;font:16px sans-serif">' +
  `<button style="min-width:44px;min-height:44px">Play</button><script>${PLAYER_SCRIPT}</script></body>`;

/** Site video key → stand-in GUID (site-videos.e2e.ts checks each page plays its own). */
const SITE_VIDEOS = {
  'founder-intro': '0b6f1c3e-2d4a-4c5b-8e9f-1a2b3c4d5e6f',
  'next-steps': '7c2e9a14-5b3d-4f6e-a8c1-2d3e4f5a6b7c',
};

/**
 * `GET /v1/site-videos/{key}`: the founder's videos in dev (and on the page-cache port); none set
 * on the Go live port.
 */
function siteVideo(mode, key, res) {
  if ((mode !== 'dev' && mode !== 'cached') || !Object.hasOwn(SITE_VIDEOS, key))
    return problem(res, 404, 'not_found');
  json(res, 200, {
    key,
    playbackUrl: playback(SITE_VIDEOS[key]),
    expiresAt: '2100-01-01T00:00:00.000Z',
  });
}

/** A search's held ending: ` held-{key}` (see the top of this file). */
const HELD_SEARCH = /\s*\bheld-([a-z0-9]+)$/;
/** Searches waiting for their key's release: key → their answers. */
const heldSearches = new Map();

/** The test hooks for held searches; true when `req` was one. */
function heldSearchHook(req, res) {
  if (req.method === 'GET' && req.url === '/__test/held-searches') {
    json(res, 200, { keys: [...heldSearches.keys()] });
    return true;
  }
  const release = /^\/__test\/release-search\/([a-z0-9]+)(\?fail)?$/.exec(
    req.url ?? '',
  );
  if (!release || req.method !== 'POST') return false;
  const waiting = heldSearches.get(release[1]) ?? [];
  heldSearches.delete(release[1]);
  for (const go of waiting) go(Boolean(release[2]));
  res.writeHead(204);
  res.end();
  return true;
}

const handler = (mode) => (req, res) => {
  if (heldSearchHook(req, res)) return;
  if (mode === 'down') return problem(res, 503, 'unavailable');
  const failHook = /^\/__test\/(fail|recover)(\?restarting)?$/.exec(
    req.url ?? '',
  );
  if (failHook && req.method === 'POST') {
    if (failHook[1] === 'fail')
      failing.set(mode, failHook[2] ? 'restarting' : 'unavailable');
    else failing.delete(mode);
    res.writeHead(204);
    return res.end();
  }
  if (failing.has(mode) && !(req.url ?? '').startsWith('/__test/'))
    return failing.get(mode) === 'restarting'
      ? restarting(res)
      : problem(res, 503, 'unavailable');
  if (req.url?.startsWith('/embed/')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PLAYER_HTML);
  }
  const sizedMedia = /^\/media\/(\d+)x(\d+)\.svg/.exec(req.url ?? '');
  if (sizedMedia) {
    const [, w, h] = sizedMedia;
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" fill="#2a3d3f"/><text x="20" y="${Math.round(h / 2)}" font-size="${Math.round(w / 10)}" fill="#cfe">DEV ${w}×${h}</text></svg>`,
    );
  }
  const url = new URL(req.url ?? '/', 'http://stub');
  const hook = /^\/__test\/(hide|show)$/.exec(url.pathname);
  // A test's own story: `heart-tmp-…` (favourites.e2e.ts), listed nowhere, or `prefetch-test-…`
  // (card-playback.e2e.ts) or `hide-test-…` (pages.e2e.ts), listed under its theme; public on
  // every port.
  if (url.pathname === '/__test/sign-later' && req.method === 'POST') {
    const slug = url.searchParams.get('slug') ?? '';
    const hours = Number(url.searchParams.get('hours'));
    if (!/^expiry-test-/.test(slug) || !Number.isFinite(hours))
      return problem(res, 400, 'validation_failed');
    signedLater.set(slug, hours * 3600_000);
    res.writeHead(204);
    return res.end();
  }
  if (url.pathname === '/__test/story' && req.method === 'POST') {
    const slug = url.searchParams.get('slug') ?? '';
    if (/^prefetch-test-[a-z0-9-]{1,50}$/.test(slug)) {
      prefetchStory(slug);
      res.writeHead(204);
      return res.end();
    }
    if (/^expiry-test-[a-z0-9-]{1,50}$/.test(slug)) {
      expiryStory(slug);
      res.writeHead(204);
      return res.end();
    }
    if (/^hide-test-[a-z0-9-]{1,50}$/.test(slug)) {
      hideStory(slug);
      res.writeHead(204);
      return res.end();
    }
    if (!/^heart-tmp-[a-z0-9-]{1,50}$/.test(slug))
      return problem(res, 400, 'validation_failed');
    stories[slug] = {
      ...base,
      id: slug.replaceAll('-', '_'),
      slug,
      title: `Heart temp story ${slug}`,
      description: 'Dummy story a hearts test made for itself.',
      body: 'Placeholder text.',
      themes: [{ id: HEART_TMP, name: 'Heart temp' }],
      publishedAt: '2026-10-22T21:00:00Z',
    };
    res.writeHead(204);
    return res.end();
  }
  // `POST /__test/story-down?slug=` as if api-public-read failed for that story; `story-up` ends it.
  const downHook = /^\/__test\/story-(down|up)$/.exec(url.pathname);
  if (downHook && req.method === 'POST') {
    const slug = url.searchParams.get('slug') ?? '';
    if (!/^hide-test-/.test(slug))
      return problem(res, 400, 'validation_failed');
    if (downHook[1] === 'down') storiesDown.add(slug);
    else storiesDown.delete(slug);
    res.writeHead(204);
    return res.end();
  }
  if (hook && req.method === 'POST') {
    const slug = url.searchParams.get('slug') ?? '';
    if (hook[1] === 'hide') hiddenOn[mode].add(slug);
    else hiddenOn[mode].delete(slug);
    res.writeHead(204);
    return res.end();
  }
  // For the stub api-user (stub-api-user.mjs), as api-user reads publicStory: every story this
  // port has public now, listed or not, as cards.
  if (url.pathname === '/__test/cards')
    return json(res, 200, {
      data: Object.values(stories)
        .filter((s) => onPort(mode, s))
        .map(summaryOf),
    });
  if (url.pathname === '/__test/reads')
    return json(res, 200, {
      reads: reads.get(url.searchParams.get('slug')) ?? 0,
    });
  if (url.pathname.startsWith('/v1/legal/')) return legal(url, res);
  const site = /^\/v1\/site-videos\/([^/]+)$/.exec(url.pathname);
  if (site) return siteVideo(mode, site[1], res);
  if (url.pathname === '/v1/stories') {
    const key = HELD_SEARCH.exec(
      url.searchParams.get('q')?.toLowerCase() ?? '',
    )?.[1];
    if (!key) return listStories(mode, url, res);
    const go = (fail) =>
      fail ? problem(res, 503, 'unavailable') : listStories(mode, url, res);
    heldSearches.set(key, [...(heldSearches.get(key) ?? []), go]);
    return;
  }
  if (url.pathname === '/v1/themes') return listThemes(mode, res);
  const rel = /^\/v1\/stories\/([^/]+)\/related$/.exec(url.pathname);
  if (rel) return related(mode, rel[1], res);
  if (req.url?.startsWith('/images/wide.svg')) {
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end(WIDE_SVG);
  }
  const match = /^\/v1\/stories\/([^/?]+)$/.exec(req.url ?? '');
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({ status: 'ok', service: 'api-public-read', db: 'up' }),
    );
  }
  // The database restarting (restarting.e2e.ts).
  if (match?.[1] === 'restarting') return restarting(res);
  // Not the API's answer but a stand-in for it being unreachable (Cloud Run's own 503).
  if (match?.[1] === 'down') {
    res.writeHead(503, { 'content-type': 'application/problem+json' });
    return res.end(
      JSON.stringify({
        type: 'about:blank',
        title: 'Unavailable',
        status: 503,
      }),
    );
  }
  if (match) reads.set(match[1], (reads.get(match[1]) ?? 0) + 1);
  const unreadable =
    match && (storiesDown.has(match[1]) ? 503 : UNREADABLE[match[1]]);
  if (unreadable === 'restarting') return restarting(res);
  if (unreadable === 503) {
    res.writeHead(503, { 'content-type': 'application/problem+json' });
    return res.end(
      JSON.stringify({
        type: 'about:blank',
        title: 'Unavailable',
        status: 503,
      }),
    );
  }
  const story = !unreadable && match && stories[match[1]];
  if (story && onPort(mode, story)) {
    res.writeHead(200, { 'content-type': 'application/json', etag: '"1"' });
    return res.end(JSON.stringify(story));
  }
  res.writeHead(404, { 'content-type': 'application/problem+json' });
  res.end(
    JSON.stringify({
      type: 'about:blank',
      title: 'Story not found',
      status: 404,
      code: 'story_not_found',
    }),
  );
};

/**
 * A server that never ends an idle connection: ending one as a test sends its next request on it
 * fails that request with "socket hang up" (stub-disconnect.e2e.ts).
 */
const createServer = (onRequest) =>
  createHttpServer({ keepAliveTimeout: 0 }, onRequest);

createServer(handler('dev')).listen(port, '127.0.0.1');
createServer(handler('live')).listen(livePort, '127.0.0.1');
createServer(handler('down')).listen(downPort, '127.0.0.1');
createServer(handler('cached')).listen(cachedPort, '127.0.0.1');
// The slow port: site-video requests held per key until released; a release with nothing held
// lets the key's next request through (the order of the two doesn't matter).
const dev = handler('dev');
const held = new Map();
const released = new Set();
createServer((req, res) => {
  const release = /^\/__test\/release-site-video\/([^/]+)$/.exec(req.url ?? '');
  if (release && req.method === 'POST') {
    const waiting = held.get(release[1]) ?? [];
    held.delete(release[1]);
    if (waiting.length === 0) released.add(release[1]);
    for (const go of waiting) go();
    res.writeHead(204);
    return res.end();
  }
  const site = /^\/v1\/site-videos\/([^/?]+)/.exec(req.url ?? '');
  if (!site) return dev(req, res);
  const key = site[1];
  if (released.delete(key)) return dev(req, res);
  held.set(key, [...(held.get(key) ?? []), () => dev(req, res)]);
}).listen(slowPort, '127.0.0.1');
