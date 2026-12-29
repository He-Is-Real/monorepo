import { randomUUID } from 'node:crypto';
import {
  expect,
  type Locator,
  type Page,
  type Request,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectNoHorizontalOverflow, expectTarget } from './helpers';
import { sentReference, shownReference } from './no-answer';
import { STUB_PORT } from './servers';
import { NO_ANSWER, TRY_AGAIN_LATER } from '../src/lib/try-again-later';

// Playing a story from its card (Joel, 2026-10-24): a video or audio card's media area plays the
// story in place, in Bunny's player (the stub's here), with a player link signed on demand by
// api-public-read (a server action reads the story). The text below still opens the story's
// page. Written cards are unchanged. One card plays at a time. Stub stories: `theme=play_test`.

const LIST = '/stories?theme=play_test';
const VIDEO = 'Play test: a wide video';
const AUDIO = 'Play test: audio';
/** components/stories/story-media.tsx: the shortest box Bunny's controls fit in. */
const PLAYER_MIN_HEIGHT = 184;
const embed = (id: string) => `http://127.0.0.1:${STUB_PORT}/embed/1/${id}?`;
const VIDEO_ID = '11111111-1111-4111-8111-111111111111';
const AUDIO_ID = '22222222-2222-4222-8222-222222222222';

const card = (page: Page, title: string) =>
  page.locator('article').filter({
    has: page.getByRole('heading', { name: title, exact: true }),
  });
const playButton = (page: Page, title: string) =>
  page.getByRole('button', { name: `Play ${title}`, exact: true });
const media = (c: Locator) => c.locator('[data-card-media]');
/** How many frames on the page have this player loaded now (what plays, whatever its src says). */
const loaded = (page: Page, id: string) =>
  page.frames().filter((f) => f.url().startsWith(embed(id))).length;

/**
 * Clicks a card where a person's click would land: on `part` (the excerpt, under the title
 * link's stretched area). The click is on the card, at that part's place in it, so Playwright
 * still checks the card holds still and is what the pointer hits, and tries again if not: once
 * the page's script runs, the masonry swaps the server's predicted heights for measured ones and
 * cards move up (story-masonry.tsx), on a slow machine just as a click lands.
 */
async function clickCardAt(c: Locator, part: Locator) {
  // Both boxes in one go, so the offset is the part's place in the card wherever the card is.
  const position = await part.evaluate((el) => {
    const card = el.closest('article')?.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return {
      x: box.x - (card?.x ?? 0) + box.width / 2,
      y: box.y - (card?.y ?? 0) + box.height / 2,
    };
  });
  await c.click({ position });
}

async function size(locator: Locator) {
  const box = await locator.boundingBox();
  return {
    width: Math.round(box?.width ?? 0),
    height: Math.round(box?.height ?? 0),
  };
}

// Every device: the size of a playing card's box depends on the card's width.
test('a card plays in its own box: same width, only as tall as the controls need, and its messages fit', async ({
  page,
}) => {
  await page.goto(LIST);
  const video = card(page, VIDEO);
  const play = playButton(page, VIDEO);
  await expectTarget(page, play);
  const before = await size(media(video));

  await play.click();
  const frame = video.locator(`iframe[title="Video: ${VIDEO}"]`);
  await expect(frame).toBeVisible();
  await expect(
    page.frameLocator(`iframe[title="Video: ${VIDEO}"]`).getByRole('button'),
  ).toBeVisible();
  // Same page and width; the same height unless that is shorter than the player's controls
  // need (184 px, PLAYER_MIN_HEIGHT): then the box grows to it once.
  await expect(page).toHaveURL(LIST);
  expect(await size(media(video))).toEqual({
    width: before.width,
    height: Math.max(before.height, PLAYER_MIN_HEIGHT),
  });
  expect(await size(frame)).toEqual(await size(media(video)));
  await expectNoHorizontalOverflow(page);
  await expectTarget(page, video.getByRole('button', { name: 'Close player' }));

  // An audio card's 2:1 box is 144 px tall on a 320 px phone: the player gets its 184 px.
  await playButton(page, AUDIO).click();
  const audio = page.locator(`iframe[title="Audio: ${AUDIO}"]`);
  await expect(audio).toBeVisible();
  expect((await size(audio)).height).toBeGreaterThanOrEqual(PLAYER_MIN_HEIGHT);

  // A failure's message stays inside the card, the longer one too.
  const gone = card(page, 'Play test: a story that has gone');
  const goneBefore = await size(media(gone));
  await playButton(page, 'Play test: a story that has gone').click();
  await expect(
    gone.getByText('This story isn’t available any more.'),
  ).toBeVisible();
  expect(await size(media(gone))).toEqual(goneBefore);
  await expectNoHorizontalOverflow(page);
  const down = card(page, 'Play test: the API is down');
  await playButton(page, 'Play test: the API is down').click();
  await expect(
    down.getByText('Something went wrong. Please try again later.'),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('the story page’s players are tall enough for Bunny’s controls', async ({
  page,
}) => {
  for (const [slug, title] of [
    ['audio-story', 'Audio: Test story: audio'],
    [
      'browse-test-03',
      'Video: Browse test story 03: a much longer title that wraps over more than one line',
    ], // 16:9
  ]) {
    await page.goto(`/stories/${slug}`);
    const frame = page.locator(`iframe[title="${title}"]`);
    await expect(frame).toBeVisible();
    expect((await size(frame)).height).toBeGreaterThanOrEqual(
      PLAYER_MIN_HEIGHT,
    );
  }
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('the media area plays the story in place, signed on demand; the text below opens the story (REQ-BRW-030)', async ({
    page,
  }) => {
    await page.goto(LIST);
    const video = card(page, VIDEO);
    await playButton(page, VIDEO).click();
    const frame = video.locator(`iframe[title="Video: ${VIDEO}"]`);
    await expect(frame).toBeVisible();
    // Signed on demand by api-public-read, and started by this click.
    const src = (await frame.getAttribute('src')) ?? '';
    expect(src.startsWith(embed(VIDEO_ID))).toBe(true);
    expect(new URL(src).searchParams.get('token')).toBe('stub');
    expect(new URL(src).searchParams.get('autoplay')).toBe('true');
    await expect(page).toHaveURL(LIST);

    // The text part still opens the story's page.
    await clickCardAt(
      video,
      video.getByText('Placeholder story for the card playback tests.'),
    );
    await expect(page).toHaveURL(/\/stories\/play-test-video$/);
    await expect(
      page.getByRole('heading', { level: 1, name: VIDEO }),
    ).toBeVisible();
  });

  // Next keeps the last few pages mounted, hidden, so Back is instant (cacheComponents): a
  // player left in a hidden page kept playing out of sight with no way to stop it. Checked by
  // what each frame has loaded, not its src (a hidden frame keeps its src, unloaded).
  test('leaving the page stops a playing card; Back comes back to the card, not the player (REQ-BRW-030)', async ({
    page,
  }) => {
    // The page's timers run on a clock the test holds: see below.
    await page.clock.install();
    await page.goto(LIST);
    const video = card(page, VIDEO);
    await playButton(page, VIDEO).click();
    await expect(
      video.locator(`iframe[title="Video: ${VIDEO}"]`),
    ).toBeVisible();
    await expect.poll(() => loaded(page, VIDEO_ID)).toBe(1);

    const audio = card(page, AUDIO);
    // From here no time passes on the page's clock until the test moves it on.
    await page.clock.pauseAt(Date.now() + 2_000);
    await clickCardAt(
      audio,
      audio.getByText('Placeholder story for the card playback tests.'),
    );
    await expect(page).toHaveURL(/\/stories\/play-test-audio$/);
    await expect.poll(() => loaded(page, VIDEO_ID)).toBe(0);
    // The blanked frame leaves the hidden page in React's next, lower-priority render. Until then
    // Back would put the player back in it (the tab's history remembers each frame's page). It
    // has 1 s, the time after which the website reports it (CPF2 A, Joel 2026-12-12). With the
    // clock held, it must leave before any of that second passes, however slow the machine
    // (a wall-clock 1 s here, counted only from when the poll above saw the player go,
    // let it stay longer, and depended on the machine's speed): nothing that waits on a timer
    // may stand between hiding the page and the frame leaving.
    await expect(page.locator(`iframe[title="Video: ${VIDEO}"]`)).toHaveCount(
      0,
    );
    await page.clock.resume();

    // One Back leaves the story page (unloading the frame added no history of its own), and the
    // card's player isn't asked for again, not even for a moment.
    const asked: string[] = [];
    page.on('request', (r) => {
      if (r.url().startsWith(embed(VIDEO_ID))) asked.push(r.url());
    });
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(LIST);
    await expect(playButton(page, VIDEO)).toBeVisible();
    await expect.poll(() => loaded(page, VIDEO_ID)).toBe(0);
    expect(asked).toEqual([]);
  });

  test('leaving a story page stops its player, and Back loads it again unstarted (REQ-BRW-030)', async ({
    page,
  }) => {
    await page.goto('/stories/play-test-video');
    const frame = page.locator(`iframe[title="Video: ${VIDEO}"]`);
    await expect(frame).toBeVisible();
    await expect.poll(() => loaded(page, VIDEO_ID)).toBe(1);

    await page.getByRole('link', { name: 'He Is Real Today, home' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => loaded(page, VIDEO_ID)).toBe(0);

    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(/\/stories\/play-test-video$/);
    await expect(frame).toBeVisible();
    await expect.poll(() => loaded(page, VIDEO_ID)).toBe(1);
    expect(
      page
        .frames()
        .find((f) => f.url().startsWith(embed(VIDEO_ID)))
        ?.url(),
    ).toContain('autoplay=false');
  });

  // Back shows a kept page again (cacheComponents) with the player link from the first
  // visit. Links last 6 to 7 hours (REQ-BRW-045), so Back after longer showed Bunny's
  // expired-link message instead of the story. A link that has expired is signed again first,
  // as a reload would (REQ-ACS-018), and the expired one is never loaded.
  test('Back to a story page after its player link has expired signs it again and plays, never loading the expired link (REQ-BRW-045, REQ-ACS-018)', async ({
    page,
    request,
  }) => {
    const slug = `expiry-test-${randomUUID().slice(0, 8)}`;
    const stub = `http://127.0.0.1:${STUB_PORT}`;
    expect(
      (await request.post(`${stub}/__test/story?slug=${slug}`)).status(),
    ).toBe(204);
    await page.clock.install();
    await page.goto(`/stories/${slug}`);
    const frame = page.locator(`iframe[title="Video: Expiry test ${slug}"]`);
    await expect(frame).toBeVisible();
    const id = /\/embed\/1\/([^?]+)/.exec(
      (await frame.getAttribute('src')) ?? '',
    )?.[1];
    expect(id).toBeTruthy();
    /** The expiry, in seconds, of every player link of this story loaded from now on. */
    const loads: number[] = [];
    page.on('request', (r) => {
      if (r.url().startsWith(embed(id ?? '')))
        loads.push(Number(new URL(r.url()).searchParams.get('expires')));
    });

    await page.getByRole('link', { name: 'He Is Real Today, home' }).click();
    await expect(page).toHaveURL(/\/$/);
    // Seven hours away: the page's clock, and the signing clock with it.
    await page.clock.fastForward('07:00:00');
    expect(
      (
        await request.post(`${stub}/__test/sign-later?slug=${slug}&hours=7`)
      ).status(),
    ).toBe(204);
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(new RegExp(`/stories/${slug}$`));
    await expect(frame).toBeVisible();
    await expect.poll(() => loaded(page, id ?? '')).toBe(1);
    const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
    expect(loads.length).toBeGreaterThan(0);
    for (const expires of loads) expect(expires).toBeGreaterThan(now);
    expect(
      Number(
        new URL((await frame.getAttribute('src')) ?? '').searchParams.get(
          'expires',
        ),
      ),
    ).toBeGreaterThan(now);
  });

  // The browser's own copy of a page (its back/forward cache) comes back as it was left, with no
  // effect run again: only `pageshow` says so. Playwright switches that cache off, so the test
  // sends the event the browser sends. It can come again while the page is still being read: one
  // expired link is read again once.
  test('a story page the browser itself kept, back after its player link has expired, signs it again, once, however often it is shown meanwhile (REQ-BRW-045, REQ-ACS-018)', async ({
    page,
    request,
  }) => {
    const slug = `expiry-test-${randomUUID().slice(0, 8)}`;
    const stub = `http://127.0.0.1:${STUB_PORT}`;
    expect(
      (await request.post(`${stub}/__test/story?slug=${slug}`)).status(),
    ).toBe(204);
    const title = `Expiry test ${slug}`;
    await page.clock.install();
    // Opened from its card: the server sends a story page's player before the page's code runs,
    // but here the code itself adds it, so once it shows, it listens. (The card's Play button
    // shows once the list's code runs.)
    await page.goto(`/stories?theme=expiry_test&q=${slug}`);
    await expect(playButton(page, title)).toBeVisible();
    await page.getByRole('link', { name: title }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${slug}$`));
    const frame = page.locator(`iframe[title="Video: ${title}"]`);
    await expect(frame).toBeVisible();
    /** Reads of the story page by its own code; each waits until `answer` is called. */
    let rereads = 0;
    let answer = () => undefined as void;
    const answered = new Promise<void>((r) => (answer = r));
    await page.route(
      (url) => url.pathname === `/stories/${slug}`,
      async (route) => {
        const headers = route.request().headers();
        if (!headers['rsc'] || headers['next-router-prefetch'])
          return route.fallback();
        rereads++;
        await answered;
        return route.fallback();
      },
    );
    const expires = async () =>
      Number(
        new URL((await frame.getAttribute('src')) ?? '').searchParams.get(
          'expires',
        ),
      );
    const first = await expires();
    const comesBack = () =>
      page.evaluate(() => {
        window.dispatchEvent(
          new PageTransitionEvent('pageshow', { persisted: true }),
        );
      });
    // Its link still good: nothing is read again.
    await comesBack();
    await page.clock.fastForward('07:00:00');
    await expect(frame).toBeVisible();
    expect(rereads).toBe(0);
    expect(
      (
        await request.post(`${stub}/__test/sign-later?slug=${slug}&hours=7`)
      ).status(),
    ).toBe(204);
    await comesBack();
    // The expired link's player is gone while the page is read.
    await expect(frame).toHaveCount(0);
    await expect.poll(() => rereads).toBe(1);
    await comesBack();
    await comesBack();
    answer();
    await expect(frame).toBeVisible();
    expect(await expires()).toBeGreaterThan(first);
    const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
    expect(await expires()).toBeGreaterThan(now);
    // Shown again with the new link: nothing more to read.
    await comesBack();
    await expect(frame).toBeVisible();
    expect(rereads).toBe(1);
  });

  // Whether a link has expired is a matter of the time that has passed, not of what the device's
  // clock says: set hours slow, it would keep an expired link; hours fast, refuse a good one.
  for (const [clock, hours] of [
    ['slow', -8],
    ['fast', 8],
  ] as const)
    test(`on a device whose clock is 8 hours ${clock}, a story’s player link is signed again only once it has expired (REQ-BRW-045)`, async ({
      page,
      request,
    }) => {
      const slug = `expiry-test-${randomUUID().slice(0, 8)}`;
      const stub = `http://127.0.0.1:${STUB_PORT}`;
      expect(
        (await request.post(`${stub}/__test/story?slug=${slug}`)).status(),
      ).toBe(204);
      const title = `Expiry test ${slug}`;
      await page.clock.install({ time: Date.now() + hours * 3600_000 });
      await page.goto(`/stories?theme=expiry_test&q=${slug}`);
      await expect(playButton(page, title)).toBeVisible();
      let reads = 0;
      page.on('request', (r) => {
        const headers = r.headers();
        if (
          new URL(r.url()).pathname === `/stories/${slug}` &&
          headers['rsc'] &&
          !headers['next-router-prefetch']
        )
          reads++;
      });
      await page.getByRole('link', { name: title }).click();
      const frame = page.locator(`iframe[title="Video: ${title}"]`);
      await expect(frame).toBeVisible();
      const expires = async () =>
        Number(
          new URL((await frame.getAttribute('src')) ?? '').searchParams.get(
            'expires',
          ),
        );
      const first = await expires();
      const comesBack = () =>
        page.evaluate(() => {
          window.dispatchEvent(
            new PageTransitionEvent('pageshow', { persisted: true }),
          );
        });
      // An hour later it is still good.
      await page.clock.fastForward('01:00:00');
      await comesBack();
      await expect(frame).toBeVisible();
      expect(reads, 'reads of the story page, its link still good').toBe(1);

      await page.clock.fastForward('06:00:00');
      expect(
        (
          await request.post(`${stub}/__test/sign-later?slug=${slug}&hours=7`)
        ).status(),
      ).toBe(204);
      await comesBack();
      await expect.poll(() => reads).toBe(2);
      await expect(frame).toBeVisible();
      expect(await expires()).toBeGreaterThan(first);
    });

  // A playing card asked for its link itself, so reading the page again brings it no new one
  // (Home, Related and favourites keep their cards; the Stories list starts again, below). `pageshow`: as above.
  test('a card left playing on a page the browser itself kept, back after its player link has expired, gets a new link, once, unstarted, and leaves focus and scroll alone (REQ-BRW-030, REQ-BRW-045)', async ({
    page,
  }) => {
    await page.clock.install();
    const start = Date.now();
    // The card's links as signed `hoursLater`, each lasting 6 hours; later ones wait for `answer`.
    let hoursLater = 0;
    let asked = 0;
    let answer = () => undefined as void;
    const answered = new Promise<void>((r) => (answer = r));
    await page.route(
      (url) => url.pathname === '/card-player',
      async (route) => {
        asked++;
        if (asked > 1) await answered;
        const response = await route.fetch();
        const src = new URL(((await response.json()) as { src: string }).src);
        src.searchParams.set(
          'expires',
          String(Math.floor(start / 1000) + (hoursLater + 6) * 3600),
        );
        await route.fulfill({ response, json: { src: src.href } });
      },
    );
    await page.goto('/');
    const frame = page.locator('[data-card-playing] iframe');
    const link = async () =>
      new URL((await frame.getAttribute('src')) ?? '').searchParams;
    const comesBack = () =>
      page.evaluate(() => {
        window.dispatchEvent(
          new PageTransitionEvent('pageshow', { persisted: true }),
        );
      });
    await page
      .getByRole('button', { name: /^Play / })
      .first()
      .click();
    await expect(frame).toBeFocused();
    expect((await link()).get('autoplay')).toBe('true');
    // Its link still good: it stays as it is.
    await comesBack();
    await expect(frame).toBeVisible();
    expect(asked).toBe(1);

    // The person had moved on, to the top of the page.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.clock.fastForward('07:00:00');
    hoursLater = 7;
    await comesBack();
    await expect(frame).toHaveCount(0);
    await comesBack();
    answer();
    await expect(frame).toHaveCount(1);
    const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
    expect(Number((await link()).get('expires'))).toBeGreaterThan(now);
    expect((await link()).get('autoplay')).toBe('false');
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
      'BODY',
    );
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    // Shown again with the new link: nothing more to ask.
    await comesBack();
    await expect(frame).toHaveCount(1);
    expect(asked).toBe(2);
  });

  test('on Stories, a card left playing on a page the browser itself kept is closed when it comes back after its player link has expired (REQ-BRW-045)', async ({
    page,
    request,
  }) => {
    const slug = `expiry-test-${randomUUID().slice(0, 8)}`;
    expect(
      (
        await request.post(
          `http://127.0.0.1:${STUB_PORT}/__test/story?slug=${slug}`,
        )
      ).status(),
    ).toBe(204);
    const title = `Expiry test ${slug}`;
    await page.clock.install();
    await page.goto(`/stories?theme=expiry_test&q=${slug}`);
    let asked = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/card-player') asked++;
    });
    await playButton(page, title).click();
    await expect(page.locator(`iframe[title="Video: ${title}"]`)).toBeVisible();
    await page.clock.fastForward('07:00:00');
    await page.evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      );
    });
    // The list starts again from a new read of the page.
    await expect(playButton(page, title)).toBeVisible();
    await expect(page.locator('iframe')).toHaveCount(0);
    expect(asked).toBe(1);
  });

  test('a playing card’s Close is a real target: the heart steps aside while it plays', async ({
    page,
  }) => {
    // Codex, #117 round 3: the card's heart sat on top of Close and took its clicks.
    await page.goto(LIST);
    const video = card(page, VIDEO);
    const heart = video.locator('[data-heart]');
    await expect(heart).toBeVisible();
    await playButton(page, VIDEO).click();
    const frame = video.locator(`iframe[title="Video: ${VIDEO}"]`);
    await expect(frame).toBeVisible();
    await expect(heart).toBeHidden();
    // A real click, where a person would tap: no `force`.
    await video.getByRole('button', { name: 'Close player' }).click();
    await expect(frame).toHaveCount(0);
    await expect(heart).toBeVisible();
  });

  test('starting another card stops the one playing (REQ-BRW-030)', async ({
    page,
  }) => {
    await page.goto(LIST);
    await playButton(page, VIDEO).click();
    await expect(page.locator(`iframe[title="Video: ${VIDEO}"]`)).toBeVisible();

    await playButton(page, AUDIO).click();
    const audio = page.locator(`iframe[title="Audio: ${AUDIO}"]`);
    await expect(audio).toBeVisible();
    expect((await audio.getAttribute('src'))?.startsWith(embed(AUDIO_ID))).toBe(
      true,
    );
    await expect(page.locator('iframe')).toHaveCount(1);
    await expect(playButton(page, VIDEO)).toBeVisible();
  });

  test('written cards open the story from anywhere on the card', async ({
    page,
  }) => {
    await page.goto(LIST);
    const written = card(page, 'Play test: written');
    // No player: its only button is the heart (favourites.e2e.ts).
    await expect(written.locator('button:not([data-heart])')).toHaveCount(0);
    await clickCardAt(
      written,
      written.getByText(
        'Placeholder text for a written story in the playback tests.',
      ),
    );
    await expect(page).toHaveURL(/\/stories\/play-test-written$/);
  });

  test('a story that has gone, or an API that is down, shows a calm message and the link still works (REQ-ERR-009)', async ({
    page,
  }) => {
    await page.goto(LIST);
    const gone = card(page, 'Play test: a story that has gone');
    const before = await size(media(gone));
    await playButton(page, 'Play test: a story that has gone').click();
    await expect(
      gone.getByText('This story isn’t available any more.'),
    ).toBeVisible();
    await expect(gone.locator('iframe')).toHaveCount(0);
    expect(await size(media(gone))).toEqual(before);

    const down = card(page, 'Play test: the API is down');
    await playButton(page, 'Play test: the API is down').click();
    await expect(
      down.getByText('Something went wrong. Please try again later.'),
    ).toBeVisible();
    // Its reference sits inside the message's line (a span, not a paragraph in a paragraph)
    // with no Copy button: the overlay on the picture takes no presses.
    const reference = down.locator('span[data-reference]');
    await expect(reference).toContainText('Reference:');
    await expect(down.locator('p p')).toHaveCount(0);
    await expect(
      down.getByRole('button', { name: 'Copy the reference' }),
    ).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    await down
      .getByRole('link', { name: 'Play test: the API is down' })
      .click();
    await expect(page).toHaveURL(/\/stories\/play-test-down$/);
  });

  // The player link comes from web's own `GET /card-player`, which reads the story from
  // api-public-read: a call with no answer says so, with the reference the call sent, and
  // pressing play again is never held behind it.
  const playerCall = (url: URL) => url.pathname === '/card-player';

  test('a call with no answer (offline) says so with that call’s reference, and playing again works (REQ-ERR-005, REQ-ERR-009, REQ-ERR-010)', async ({
    page,
  }) => {
    await page.goto(LIST);
    let failed: Request | undefined;
    await page.route(playerCall, (route) => {
      if (failed) return route.fallback();
      failed = route.request();
      return route.abort('internetdisconnected');
    });
    const video = card(page, VIDEO);
    await playButton(page, VIDEO).click();
    await expect(video.getByText(NO_ANSWER)).toBeVisible();
    await expect(video.getByText(TRY_AGAIN_LATER)).toHaveCount(0);
    expect(failed).toBeDefined();
    expect(await shownReference(video)).toBe(sentReference(failed!));
    await playButton(page, VIDEO).click();
    await expect(
      video.locator(`iframe[title="Video: ${VIDEO}"]`),
    ).toBeVisible();
  });

  test('no answer in time: playing again sends a new call that is answered, though the first never was (REQ-ERR-005)', async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto(LIST);
    // The first call is held open and never answered; later ones go through.
    let calls = 0;
    await page.route(playerCall, (route) => {
      calls += 1;
      return calls === 1 ? undefined : route.fallback();
    });
    const video = card(page, VIDEO);
    await playButton(page, VIDEO).click();
    await expect.poll(() => calls).toBe(1);
    await page.clock.fastForward('00:31');
    await expect(video.getByText(NO_ANSWER)).toBeVisible();
    await playButton(page, VIDEO).click();
    await expect(
      video.locator(`iframe[title="Video: ${VIDEO}"]`),
    ).toBeVisible();
    expect(calls).toBe(2);
  });

  test('the database restarting: “something went wrong” on the card, and the countdown at the bottom with that call’s reference (REQ-ERR-025, REQ-ERR-010)', async ({
    page,
  }) => {
    await page.goto(LIST);
    let sent: Request | undefined;
    page.on('request', (r) => {
      if (playerCall(new URL(r.url()))) sent = r;
    });
    const title = 'Play test: the database is restarting';
    const restarting = card(page, title);
    await playButton(page, title).click();
    await expect(restarting.getByText(TRY_AGAIN_LATER)).toBeVisible();
    const notice = page.locator('[data-restarting-notice]');
    await expect(notice).toContainText(
      'Our compute is currently restarting. Please try again in about 2 minutes.',
    );
    expect(sent).toBeDefined();
    expect(await shownReference(notice)).toBe(sentReference(sent!));
    expect(await shownReference(restarting)).toBe(sentReference(sent!));
  });

  test('a card that plays after the restart keeps the countdown: only our server for signed-in people or staff shows the database is back (REQ-ERR-027)', async ({
    page,
  }) => {
    await page.goto(LIST);
    const title = 'Play test: the database is restarting';
    await playButton(page, title).click();
    const notice = page.locator('[data-restarting-notice]');
    await expect(notice).toBeVisible();
    // api-public-read can answer from the stories it keeps while the database is down, so a card
    // that plays says nothing about the restart.
    await playButton(page, VIDEO).click();
    await expect(
      card(page, VIDEO).locator(`iframe[title="Video: ${VIDEO}"]`),
    ).toBeVisible();
    await expect(notice).toBeVisible();
  });
});

test.describe('keyboard and home', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !['phone-320', 'desktop-1280'].includes(info.project.name),
      'checked on one phone and one desktop',
    );
  });

  test('Enter and Space play, focus moves into the player, Escape stops it', async ({
    page,
  }) => {
    await page.goto(LIST);
    const video = card(page, VIDEO);
    const play = playButton(page, VIDEO);
    await play.focus();
    // The card's link comes straight after its play button.
    await page.keyboard.press('Tab');
    await expect(video.getByRole('link', { name: VIDEO })).toBeFocused();
    await play.focus();
    await page.keyboard.press('Enter');
    const frame = video.locator(`iframe[title="Video: ${VIDEO}"]`);
    await expect(frame).toBeFocused();

    const close = video.getByRole('button', { name: 'Close player' });
    await close.focus();
    await page.keyboard.press('Escape');
    await expect(frame).toHaveCount(0);
    await expect(play).toBeFocused();

    await page.keyboard.press('Space');
    await expect(frame).toBeFocused();
    await close.press('Enter');
    await expect(frame).toHaveCount(0);
    await expect(play).toBeFocused();
  });

  test('home’s “Recently shared” cards play in place too', async ({ page }) => {
    await page.goto('/');
    const audio = page.getByRole('button', { name: 'Play Test story: audio' });
    await expectTarget(page, audio);
    await audio.click();
    await expect(
      page.locator('iframe[title="Audio: Test story: audio"]'),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await expectNoHorizontalOverflow(page);
  });
});

// Codex, #77: player links are signed only for stories someone plays or opens, so nothing
// prefetches a story's page (which reads the story, and so signs its links). The stub counts
// each story's reads; each run makes its own story, so repeats and workers never share a count.
test.describe('signing on demand', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !['phone-320', 'desktop-1280'].includes(info.project.name),
      'checked on one phone and one desktop',
    );
  });

  test('a story is read only when its card is played, never ahead of it', async ({
    page,
    request,
  }) => {
    const slug = `prefetch-test-${randomUUID()}`;
    const title = `Prefetch test ${slug}`;
    expect(
      (
        await request.post(
          `http://127.0.0.1:${STUB_PORT}/__test/story?slug=${slug}`,
        )
      ).status(),
    ).toBe(204);
    const reads = async () =>
      (
        await (
          await request.get(
            `http://127.0.0.1:${STUB_PORT}/__test/reads?slug=${slug}`,
          )
        ).json()
      ).reads as number;
    // Every request the browser makes for the story's page (a prefetch is one).
    const asked: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === `/stories/${slug}`) asked.push(r.url());
    });
    await page.goto(`/stories?theme=prefetch_test&q=${slug}`);
    // The card's Play button shows once the page has hydrated: from then on Next would
    // prefetch the link in view, and on hover.
    await expect(playButton(page, title)).toBeVisible();
    const link = page.getByRole('link', { name: title });
    await link.scrollIntoViewIfNeeded();
    await link.hover();
    await page.waitForLoadState('networkidle');
    expect(asked, 'nothing asked for the story’s page').toEqual([]);
    expect(await reads()).toBe(0);

    await playButton(page, title).click();
    await expect(page.locator(`iframe[title="Video: ${title}"]`)).toBeVisible();
    expect(await reads()).toBe(1);
  });
});

test("a story page's related cards play in place from 1024 px", async ({
  page,
}, info) => {
  // Below 1024 px, Related is a small list of links (story-view.tsx), as on phones.
  test.skip(info.project.name !== 'desktop-1280', 'one desktop');
  await page.goto('/stories/browse-test-03');
  const related = page.getByRole('region', { name: 'Related stories' });
  const play = related.getByRole('button', { name: /^Play / }).first();
  await expectTarget(page, play);
  const title = ((await play.getAttribute('aria-label')) ?? '').slice(5);
  await play.click();
  await expect(related.locator(`iframe[title$=": ${title}"]`)).toBeVisible();
  await expect(page).toHaveURL(/\/stories\/browse-test-03$/);
  await expectNoHorizontalOverflow(page);
});

// Joel, 2026-10-31: every related preview keeps its own (clamped) shape, on phones' small
// list and in the desktop row, and a video plays in its own shape's box (as browse's cards
// do). Stub: `aspect-test`'s related stories.
test('a story page’s related previews keep their own shapes', async ({
  page,
}, info) => {
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
  const shapes = [
    ['Aspect test: a 3:4 picture', 3 / 4],
    ['Aspect test: a 9:16 video', 9 / 16],
    ['Aspect test: a 16:9 video', 16 / 9],
  ] as const;
  const ratio = async (locator: Locator) => {
    const { width, height } = (await locator.boundingBox()) ?? {
      width: 0,
      height: 1,
    };
    return width / height;
  };
  await page.goto('/stories/aspect-test');
  const related = page.getByRole('region', { name: 'Related stories' });
  await expect(related).toBeVisible();
  await expectNoHorizontalOverflow(page);

  if (info.project.name === 'phone-320') {
    // The small list: each picture fits its slot at its own shape.
    for (const [title, aspect] of shapes) {
      const link = related.getByRole('link', { name: title });
      await expectTarget(page, link);
      const picture = link.locator('[data-related-picture]');
      await expect(picture.locator('img')).toBeVisible();
      expect(await ratio(picture), title).toBeCloseTo(aspect, 1);
    }
    return;
  }

  const cardOf = (title: string) =>
    related.locator('article').filter({
      has: page.getByRole('heading', { name: title, exact: true }),
    });
  // Mixed heights line up at the top.
  const tops = await Promise.all(
    shapes.map(async ([title]) => (await cardOf(title).boundingBox())?.y ?? -1),
  );
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  for (const [title, aspect] of shapes) {
    const c = cardOf(title);
    await expect(media(c).locator('img')).toBeVisible();
    expect(await ratio(media(c)), title).toBeCloseTo(aspect, 1);
    if (title.includes('video')) {
      // Plays in place in that box, as in browse: the player shows the whole clip in it.
      await playButton(page, title).click();
      await expect(c.locator(`iframe[title="Video: ${title}"]`)).toBeVisible();
      const box = await size(media(c));
      expect(
        Math.abs(box.height - Math.max(box.width / aspect, PLAYER_MIN_HEIGHT)),
        `${title}: playing`,
      ).toBeLessThanOrEqual(1);
    }
  }
});

// Codex, #82: each Related layout is hidden at the other's widths, so a card playing in the
// desktop row would keep playing, out of sight and with no "Close player", once the screen
// rotates below 1024 px. Hiding it stops it.
test('rotating a tablet so Related’s cards hide stops the one playing', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'ipad-air-landscape', 'one tablet');
  await page.goto('/stories/browse-test-03');
  const related = page.getByRole('region', { name: 'Related stories' });
  const play = related.getByRole('button', { name: /^Play / }).first();
  const title = ((await play.getAttribute('aria-label')) ?? '').slice(5);
  await play.click();
  const frame = related.locator(`iframe[title$=": ${title}"]`);
  await expect(frame).toBeVisible();

  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(frame).toHaveCount(0);
  // Rotating back shows the card ready to play again, not playing.
  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(play).toBeVisible();
  await expect(frame).toHaveCount(0);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'one device');
  });

  test('the media area is a plain link to the story', async ({ page }) => {
    await page.goto(LIST);
    await media(card(page, VIDEO)).click();
    await expect(page).toHaveURL(/\/stories\/play-test-video$/);
  });
});
