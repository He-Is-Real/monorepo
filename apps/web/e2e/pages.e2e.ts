import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from './policy-watch';
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  browseFilters,
  chooseOption,
  expectAllTargets,
  expectChosen,
  expectNoHorizontalOverflow,
  expectTarget,
  nearEndSettled,
  watchStoriesOpening,
  recordAnnouncements,
  shots,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { STUB_URL, WEB_DOWN_URL } from './servers';

// M1 step 6b-1: home, browse and the story pages on every device in the matrix, light and dark
// (no sideways scroll, 44 px targets, screenshots), then the behaviour that needs a real browser:
// loading more as the end comes near, to the end of the list, Back, keyboard order, the share popup and the
// masonry's balance. The stub API serves 54 published stories (e2e/stub-api.mjs).

const cards = (page: Page) => page.locator('main ul.masonry > li');

/**
 * Brings the end of browse's list into view, as a reader scrolling down does: its last card,
 * instantly. Loading more watches for the end coming near, so the list sees this however
 * late its JavaScript starts. Jumping to the page's very end instead (the footer, smoothly)
 * could pass the end between two frames under load and never be seen (#119).
 */
async function scrollToEnd(page: Page) {
  await cards(page)
    .last()
    .evaluate((li) => li.scrollIntoView({ block: 'end', behavior: 'instant' }));
}

/**
 * Scrolls to the end of the list again and again, each time waiting for more cards, until
 * `end` shows. How many pages each scroll brings (one, or more on a tall screen) doesn't matter.
 */
async function scrollUntil(page: Page, end: Locator) {
  while (!(await end.isVisible())) {
    const before = await cards(page).count();
    await scrollToEnd(page);
    await expect
      .poll(async () => (await end.isVisible()) || (await cards(page).count()))
      .not.toBe(before);
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    test('home fits: hero, newest stories, giving', async ({ page }, info) => {
      const response = await page.goto('/');
      // Noindex in dev: header and meta tag.
      expect(response?.headers()['x-robots-tag']).toBe('noindex, nofollow');
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex, nofollow',
      );
      // The theme follows the device by default.
      await expect(page.locator('html')).toHaveClass(
        scheme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/,
      );
      await expect(
        page.getByRole('heading', { level: 1, name: /Is God Real\?/ }),
      ).toBeVisible();
      // The newest stories, never a chosen one (Joel, 2026-10-23: no featured stories).
      await expect(page.locator('main article')).toHaveCount(3);
      await expect(
        page
          .getByRole('heading', { level: 3 })
          .first()
          .getByRole('link', { name: 'Test story: audio' }),
      ).toBeVisible();
      await expectTarget(page, page.getByRole('link', { name: 'Sign in' }));
      // No made-up figures until they're confirmed (2026-10-24, pending Joel).
      await expect(page.getByText('Countries reached')).toHaveCount(0);
      // The backdrop photo loads and is decorative (empty alt).
      const backdrop = page.locator('main > section').first().locator('img');
      await expect(backdrop).toHaveAttribute('alt', '');
      await expect
        .poll(() =>
          backdrop.evaluate((img: HTMLImageElement) => img.naturalWidth),
        )
        .toBeGreaterThan(0);
      await expect(
        page.getByRole('heading', { name: 'Support this work' }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'home-full');
    });

    test('browse fits: filters and the masonry', async ({ page }, info) => {
      await page.goto('/stories');
      await expect(
        page.getByRole('heading', { level: 1, name: 'God Stories' }),
      ).toBeVisible();
      await expect(cards(page)).toHaveCount(15);
      await expect(page.getByLabel('Search stories')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'browse');
      // With filters chosen: the chips under the search box on tablets and phones.
      await page.goto('/stories?theme=hope&format=video&sort=oldest');
      await expect(page.getByText('Video stories about Hope')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'browse-filtered');

      await page.goto('/stories?q=nothing-matches-this');
      await expect(
        page.getByText('No stories match these filters yet.'),
      ).toBeVisible();
      await expectTarget(
        page,
        page.getByRole('link', { name: 'Clear filters' }),
      );
    });

    test('story pages fit: video, audio, written with and without an image', async ({
      page,
    }, info) => {
      for (const slug of [
        'video-story',
        'audio-story',
        'browse-test-05', // written, 3:2 image
        'browse-test-02', // written, no image
        'long-words',
      ]) {
        await page.goto(`/stories/${slug}`);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        // No breadcrumb (Joel, 2026-10-24): it could show only one of a story's themes; the
        // header's Stories link and the tag chips are the ways back.
        await expect(
          page.getByRole('navigation', { name: 'Breadcrumb' }),
        ).toHaveCount(0);
        await expect(
          page.getByRole('heading', { name: 'Related stories' }),
        ).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectAllTargets(page);
        await shots(page, info.project.name, scheme, `story-${slug}`);
      }

      // The share popup fits on the screen, with full-size targets.
      await page.goto('/stories/video-story');
      await page.getByRole('button', { name: 'Share' }).click();
      const popup = page.getByRole('dialog');
      await expect(
        popup.getByRole('heading', { name: 'Share this story' }),
      ).toBeVisible();
      // Measure after its opening animation (it scales up from 95%) and the web font (text
      // set in the fallback font first can reflow the popup's height).
      await popup.evaluate((el) =>
        Promise.all([
          ...el.getAnimations({ subtree: true }).map((a) => a.finished),
          document.fonts.ready,
        ]),
      );
      const box = await popup.boundingBox();
      const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
      expect(
        (box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width,
      ).toBe(true);
      // Codex review of #66, finding 6: on a 320 × 568 phone the popup must fit vertically too
      // (it scrolls inside itself when it can't), so Copy link is always reachable.
      expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
        height + 0.5,
      );
      const copy = popup.getByRole('button', { name: /Copy link/ });
      await copy.scrollIntoViewIfNeeded();
      await expect(copy).toBeInViewport();
      // The popup sits at a fractional offset (Radix's transform), so at 2.5× and 3× a 44 px
      // option can measure 43.9999 px: allow a hundredth of a pixel of rounding.
      for (const option of await popup.locator('a, button').all())
        expect(
          (await option.boundingBox())?.height ?? 0,
        ).toBeGreaterThanOrEqual(44 - 0.01);
      await shots(page, info.project.name, scheme, 'story-share');
    });

    test('the giving placeholder fits: no payment, a way back to the stories', async ({
      page,
    }, info) => {
      await page.goto('/donate');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Giving isn’t open yet' }),
      ).toBeVisible();
      await expect(page.locator('main form, main input')).toHaveCount(0);
      const back = page.getByRole('link', { name: 'Read the stories' });
      await expectTarget(page, back);
      await expect(back).toHaveAttribute('href', '/stories');
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'donate');
    });
  });
}

// Codex round 2, finding 1: the phone menu closes whenever one of its links is used, also
// when the link leads to the section already open (same pathname). Every phone-width device.
test.describe('phone menu', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    const width = info.project.use.viewport?.width ?? 0;
    test.skip(width >= 640, 'the menu button shows below 640 px only');
  });

  for (const [from, link, to] of [
    ['/stories?theme=loss', 'Stories', /\/stories$/],
    ['/share', 'Share your story', /\/share$/],
  ] as const) {
    test(`tapping “${link}” on ${from} closes the menu`, async ({ page }) => {
      await page.goto(from);
      const menu = page.getByRole('button', { name: 'Menu' });
      await menu.click();
      const panel = page.locator('[data-mobile-nav]');
      await panel.getByRole('link', { name: link, exact: true }).click();
      await expect(page).toHaveURL(to);
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('navigation', { name: 'Menu' })).toBeHidden();
      // Focus is free again: Tab leaves the menu.
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(
          () => !!document.activeElement?.closest('[data-mobile-nav]'),
        ),
      ).toBe(false);
    });
  }
});

test.describe('behaviour', () => {
  // Playwright needs the fixtures argument as an object pattern, even when none are used.
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !['phone-320', 'desktop-1280'].includes(info.project.name),
      'behaviour is checked on one phone and one desktop',
    );
  });

  // Themes plan v3 (mockup 3): each category's highlighted themes first, under its name; the
  // others (only those a published story uses) unfold in place under "More themes", in their own
  // category (Joel, 2026-11-01: no second list), with a plain search.
  test('browse by theme: highlighted themes first, More themes unfolds each category in place with a search; no title but the categories’ (REQ-BRW-093)', async ({
    page,
  }, info) => {
    await page.goto('/stories');
    // In the filters column, or the Filters panel on a phone.
    const themes = (await browseFilters(page)).getByRole('navigation', {
      name: 'Themes',
    });
    // Under the phone panel's own title, "Filters" (level 2), or straight under the page's.
    const headings = themes.getByRole('heading', {
      level: info.project.name === 'phone-320' ? 3 : 2,
    });
    await expect(headings).toHaveText(['Feelings', 'Topics']);
    await expect(page.getByRole('heading', { name: 'Themes' })).toHaveCount(0);
    await expect(themes.getByRole('link', { name: 'Gratitude' })).toBeVisible();
    // Not highlighted, so not shown first; Waiting no story here uses, so never.
    await expect(themes.getByRole('link', { name: 'Grief' })).toHaveCount(0);
    const more = themes.getByRole('button', { name: 'More themes' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    // Each category once, in its usual order, its hidden themes inside its own row.
    await expect(headings).toHaveText(['Feelings', 'Journeys', 'Topics']);
    const feelings = themes.getByRole('list', { name: 'Feelings' });
    await expect(feelings.getByRole('link', { name: 'Grief' })).toBeVisible();
    await expect(feelings.getByRole('link', { name: 'Hope' })).toBeVisible();
    await expect(themes.getByRole('link', { name: 'Faith' })).toBeVisible();
    await expect(themes.getByRole('link', { name: 'Waiting' })).toHaveCount(0);
    await expect(
      themes.getByRole('button', { name: 'Fewer themes' }),
    ).toHaveAttribute('aria-expanded', 'true');
    await expectNoHorizontalOverflow(page);
    await themes.getByRole('searchbox', { name: 'Search themes' }).fill('GRI');
    await expect(headings).toHaveText(['Feelings']);
    await expect(themes.getByRole('link', { name: 'Faith' })).toHaveCount(0);
    await themes.getByRole('link', { name: 'Grief' }).click();
    await expect(page).toHaveURL(/\/stories\?theme=grief$/);
    await expect(page.getByText('Showing stories about Grief')).toBeVisible();
    // Chosen, so it's shown first now, and pressing it again shows every story.
    const chosen = themes.getByRole('link', { name: 'Grief' });
    await expect(chosen).toHaveAttribute('aria-current', 'true');
    // Chosen: the ✓, which no other chip has.
    await expect(chosen.locator('[data-chip-tick]')).toBeVisible();
    await expect(themes.locator('[data-chip-tick]')).toHaveCount(1);
    await expect(page.locator('main article').first()).toBeVisible();
    await chosen.click();
    await expect(page).toHaveURL(/\/stories$/);
    await expect(themes.locator('[data-chip-tick]')).toHaveCount(0);
  });

  test('a highlighted theme with no stories says so, and an unknown theme shows every story (A14, REQ-BRW-011, REQ-BRW-083)', async ({
    page,
  }) => {
    await page.goto('/stories?theme=gratitude');
    await expect(page.getByText('No stories yet.')).toBeVisible();
    await page.goto('/stories?theme=not_a_theme');
    await expect(page.getByText(/Showing stories about/)).toHaveCount(0);
    await expect(page.locator('main article').first()).toBeVisible();
  });

  test('home: one row per category with highlighted themes, each leading to browse by it (REQ-BRW-082)', async ({
    page,
  }) => {
    await page.goto('/');
    const explore = page.locator('section[aria-labelledby="explore"]');
    await expect(explore.getByRole('heading', { level: 3 })).toHaveText([
      'Feelings',
      'Topics',
    ]);
    await expect(explore.getByRole('link', { name: /Hope/ })).toHaveAttribute(
      'href',
      '/stories?theme=hope',
    );
    await expect(explore.getByRole('link', { name: /Faith/ })).toHaveCount(0);
  });

  // Joel, 2026-10-31: no page cap. The stub's 54 stories are 4 pages of 15.
  test('browse loads the next page on its own whenever the end comes near, to the end (REQ-BRW-028)', async ({
    page,
  }) => {
    await page.goto('/stories');
    await expect(cards(page)).toHaveCount(15);
    const announced = await recordAnnouncements(page);

    const end = page.getByText('You’ve seen every story here.');
    await scrollUntil(page, end);
    await expect(cards(page)).toHaveCount(54);
    // Screen readers hear that more loaded, for each of the 3 pages, never how many (no
    // story counts anywhere).
    expect(await announced()).toEqual([
      'More stories loaded.',
      '',
      'More stories loaded.',
      '',
      'More stories loaded.',
    ]);
    await expect(page).toHaveURL(/[?&]pages=4$/);
    // Past the old cap of two automatic pages, with no button on the way.
    await expect(
      page.getByRole('button', { name: 'Show more stories' }),
    ).toHaveCount(0);
    await expect(page.getByText('Loading more stories…')).toHaveCount(0);
    // Loads on their own never take the reader's focus.
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
      'BODY',
    );
  });

  test('the footer’s “Browse stories” link opens the top of Stories at once, with the site’s smooth scrolling still set (REQ-BRW-028)', async ({
    page,
  }) => {
    await page.goto('/about');
    const link = page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'Browse stories' });
    await link.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const expectStoriesAtItsTop = await watchStoriesOpening(page);
    await link.click();
    await expect(page).toHaveURL(/\/stories/);
    await expectStoriesAtItsTop('/stories');
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).scrollBehavior,
      ),
    ).toBe('smooth');
  });

  // A screen-reader user jumping to the footer landmark, a scroll position restored at the
  // bottom, or End on a short screen: the reader lands past the list's end in one jump, without
  // scrolling through it. On a 320 px phone the footer is taller than the screen, so the end
  // is then above the screen, never below it.
  test('a jump straight to the bottom of the page, past the end of the list, loads more (REQ-BRW-028)', async ({
    page,
  }, info) => {
    test.skip(
      info.project.name !== 'phone-320',
      'only on the phone is the footer taller than the screen',
    );
    await page.goto('/stories');
    await expect(cards(page)).toHaveCount(15);
    await nearEndSettled(page);
    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: 'instant',
      }),
    );
    // The end of the list is above the screen: the jump went past it.
    expect(
      await page
        .locator('[data-near-end]')
        .evaluate((end) => end.getBoundingClientRect().bottom),
    ).toBeLessThan(0);
    await expect(cards(page)).toHaveCount(30);
    await expect(page).toHaveURL(/[?&]pages=2$/);
    // The footer stays where the reader is, above it the new stories: resting there loads one
    // page per arrival, as one scroll down does, not the whole list.
    await nearEndSettled(page);
    await expect(cards(page)).toHaveCount(30);
    // Each new jump there is noticed again.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await nearEndSettled(page);
    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: 'instant',
      }),
    );
    await expect(cards(page)).toHaveCount(45);
  });

  test('Back from a story shows the same loaded list', async ({ page }) => {
    // Loads past the second page wait, so the list stops at 30: where 30 cards still end near
    // the screen's bottom, it would otherwise load a third page at once, sometimes before the
    // count is seen. Loading more is a GET to /more-stories.
    let loads = 0;
    const held: Route[] = [];
    await page.route('**/more-stories*', (route) => {
      loads += 1;
      if (loads === 1) return route.continue();
      held.push(route);
      return undefined;
    });
    await page.goto('/stories');
    await scrollToEnd(page);
    await expect(cards(page)).toHaveCount(30);
    await expect(page).toHaveURL(/pages=2/);
    // Each card's story link, in order.
    const links = () =>
      cards(page).evaluateAll((lis) =>
        lis.map((li) => li.querySelector('a')?.getAttribute('href')),
      );
    const loaded = (await links()).slice(0, 30);
    // Let the held loads go before leaving.
    await page.unroute('**/more-stories*');
    for (const route of held) await route.continue();
    await cards(page).nth(20).getByRole('link').click();
    await expect(page).toHaveURL(/\/stories\/[a-z0-9-]+$/);
    await page.goBack();
    // The same 30 come back, in order, rather than the first page again. Back restores the
    // scroll position near the end, so the list may go on to load more on its own at once:
    // whether it has yet is timing, so neither the count nor `pages=` is pinned.
    await expect(page).toHaveURL(/pages=[234]/);
    await expect.poll(async () => (await links()).slice(0, 30)).toEqual(loaded);
  });

  test('keyboard: skip link first, filters before the cards', async ({
    page,
  }, info) => {
    await page.goto('/stories');
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('link', { name: 'Skip to content' }),
    ).toBeFocused();
    await page.getByLabel('Search stories').focus();
    const order: string[] = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el?.closest('article') ? 'card' : (el?.textContent ?? '').trim();
      });
      order.push(label);
      if (label === 'card') break;
    }
    // The search box's magnifier first; then, on a computer, the filters column, and
    // on a phone the Filters button (the filters are in its panel).
    expect(order[0]).toBe('Search');
    if (info.project.name === 'desktop-1280') {
      expect(order[1]).toBe('Favourites only');
      expect(order.indexOf('Healing')).toBeGreaterThan(1);
    } else {
      expect(order[1]).toBe('Filters');
      expect(order).not.toContain('Healing');
    }
    expect(order.at(-1)).toBe('card');
  });

  test('share opens from the keyboard and Escape gives focus back', async ({
    page,
  }) => {
    await page.goto('/stories/video-story');
    const share = page.getByRole('button', { name: 'Share' });
    await share.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Share this story' }),
    ).toBeVisible();
    const whatsapp = page.getByRole('link', { name: /WhatsApp/ });
    expect(await whatsapp.getAttribute('href')).toContain(
      encodeURIComponent('/stories/video-story'),
    );
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('heading', { name: 'Share this story' }),
    ).toHaveCount(0);
    await expect(share).toBeFocused();
  });

  test('the masonry keeps its columns balanced and in date order (REQ-BRW-027)', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'three columns');
    await page.goto('/stories');
    await expect(cards(page)).toHaveCount(15);
    // The measured layout: every card's row span (--m, story-masonry.tsx) is the one its
    // rendered height needs (spanFor in lib/masonry.ts: 4 px rows, 24 px gap). Until then the
    // spans are the server's predictions, and pictures still loading can change the heights.
    const layout = () =>
      cards(page).evaluateAll((lis) =>
        lis.map((li, index) => {
          const r = (
            li.firstElementChild as HTMLElement
          ).getBoundingClientRect();
          return {
            index,
            x: Math.round(r.x),
            bottom: r.bottom,
            height: r.height,
            top: r.top,
            measured:
              li.style.getPropertyValue('--m') ===
              String(Math.ceil((r.height + 24) / 4)),
          };
        }),
      );
    await expect
      .poll(async () => (await layout()).every((b) => b.measured))
      .toBe(true);
    const boxes = await layout();
    const columns = new Map<number, number>();
    for (const b of boxes)
      columns.set(b.x, Math.max(columns.get(b.x) ?? 0, b.bottom));
    expect(columns.size).toBe(3);
    const bottoms = [...columns.values()];
    const tallest = Math.max(...boxes.map((b) => b.height));
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThan(tallest);
    // No overlaps within a column (the measured spans hold every card).
    const byColumn = [...columns.keys()].map((x) =>
      boxes.filter((b) => b.x === x).sort((a, b) => a.top - b.top),
    );
    for (const col of byColumn)
      for (let i = 1; i < col.length; i++)
        expect(col[i].top).toBeGreaterThanOrEqual(col[i - 1].bottom - 1);
    // Date order: the list is newest first, and down each column the cards keep that order.
    for (const col of byColumn)
      expect(col.map((b) => b.index)).toEqual(
        col.map((b) => b.index).sort((a, b) => a - b),
      );
  });

  // Codex review of #66, findings 1, 3, 4, 5 and 7.
  test('a story hidden since the last render is gone when the same filters are sent again', async ({
    page,
    request,
  }) => {
    // A story of this run's own, so no other test or repeat hides or shows it.
    const mine = `hide-test-${randomUUID()}`;
    const stub = STUB_URL;
    expect(
      (await request.post(`${stub}/__test/story?slug=${mine}`)).status(),
    ).toBe(204);
    await page.goto(`/stories?theme=hide_test&q=${mine}`);
    const card = page.getByRole('link', { name: `Hide test story ${mine}` });
    await expect(card).toBeVisible();
    await request.post(`${stub}/__test/hide?slug=${mine}`);
    try {
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(card).toHaveCount(0);
    } finally {
      await request.post(`${stub}/__test/show?slug=${mine}`);
    }
  });

  test('after Back, the filter fields show the filters of the list on screen', async ({
    page,
  }) => {
    await page.goto('/stories?format=audio');
    await page.getByLabel('Search stories').fill('placeholder');
    const filters = await browseFilters(page);
    await chooseOption(filters.getByLabel('Format'), 'Video');
    await expect(page).toHaveURL(/format=video/);
    await page.goBack();
    await expect(page).toHaveURL(/\/stories\?format=audio$/);
    await expectChosen(filters.getByLabel('Format'), 'Audio');
    await expect(page.getByLabel('Search stories')).toHaveValue('');
  });

  test('a failed load offers Try again, never retries on its own, and Try again works; its reference is the one the load sent (REQ-ERR-001, REQ-ERR-010)', async ({
    page,
  }) => {
    await page.goto('/stories');
    await expect(cards(page)).toHaveCount(15);
    // The first load gets an answer, an error.
    let loads = 0;
    let sent = '';
    await page.route('**/more-stories*', (route) => {
      loads += 1;
      if (loads === 1) sent = sentReference(route.request());
      return loads === 1
        ? route.fulfill({ status: 500, contentType: 'text/plain', body: '' })
        : route.continue();
    });
    await scrollToEnd(page);
    await expect(
      page.getByText('Something went wrong. Please try again later.'),
    ).toBeVisible();
    await expect(page.getByText(/couldn’t reach/)).toHaveCount(0);
    await expect(page.getByText('Loading more stories…')).toHaveCount(0);
    // The reference shown is the one the load sent, which web's log line for it carries.
    expect(sent).not.toBe('');
    expect(await shownReference(page.locator('main'))).toBe(sent);
    // At the end of the list again, nothing is asked for until the reader says so.
    await page.evaluate(() => window.scrollTo(0, 0));
    await nearEndSettled(page);
    await scrollToEnd(page);
    expect(await nearEndSettled(page)).toBe(true);
    await expect(
      page.getByText('Something went wrong. Please try again later.'),
    ).toBeVisible();
    expect(loads).toBe(1);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => cards(page).count()).toBeGreaterThanOrEqual(30);
    // Keyboard and screen-reader users carry on from the first new story.
    await expect(cards(page).nth(15).getByRole('link')).toBeFocused();
  });

  test('loading more while offline says the site couldn’t be reached, keeps the stories, and Try again works once back (REQ-ERR-005, REQ-ERR-043)', async ({
    page,
    context,
  }) => {
    await page.goto('/stories');
    await expect(cards(page)).toHaveCount(15);
    await context.setOffline(true);
    await scrollToEnd(page);
    await expect(
      page.getByText(
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();
    await expect(
      page.getByText('Something went wrong. Please try again later.'),
    ).toHaveCount(0);
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    await expect(tryAgain).toBeVisible();
    // The stories already shown stay.
    await expect(cards(page)).toHaveCount(15);
    await context.setOffline(false);
    await tryAgain.click();
    await expect.poll(() => cards(page).count()).toBeGreaterThanOrEqual(30);
    await expect(page.getByText(/couldn’t reach/)).toHaveCount(0);
  });

  test('a load with no answer in time is cancelled, says the site couldn’t be reached, and Try again sends a new one (REQ-ERR-005, REQ-ERR-043)', async ({
    page,
  }) => {
    // The page's clock, so the time allowed can pass at once.
    await page.clock.install();
    await page.goto('/stories');
    await expect(cards(page)).toHaveCount(15);
    // The first load never gets an answer; later ones go through.
    let loads = 0;
    let cancelled = false;
    page.on('requestfailed', (req) => {
      if (req.url().includes('/more-stories')) cancelled = true;
    });
    await page.route('**/more-stories*', (route) => {
      loads += 1;
      return loads === 1 ? undefined : route.continue();
    });
    await scrollToEnd(page);
    await expect(page.getByText('Loading more stories…')).toBeVisible();
    expect(loads).toBe(1);
    await page.clock.fastForward('00:31');
    await expect(
      page.getByText(
        'We couldn’t reach He Is Real. Check your internet connection and try again.',
      ),
    ).toBeVisible();
    // The browser gave up on that request rather than leaving it to finish later.
    await expect.poll(() => cancelled).toBe(true);
    await expect(cards(page)).toHaveCount(15);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => cards(page).count()).toBeGreaterThanOrEqual(30);
    expect(loads).toBeGreaterThanOrEqual(2);
    await expect(page.getByText(/couldn’t reach/)).toHaveCount(0);
  });

  test('keyboard focus stays in the open phone menu', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'phone-320', 'phones only');
    await page.goto('/');
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.click();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const el = document.activeElement;
        return !!el?.closest('[data-mobile-nav]');
      });
      expect(inside, `Tab ${i + 1} left the open menu`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('navigation', { name: 'Menu' })).toBeHidden();
    await expect(menu).toBeFocused();
  });
});

test.describe('story pages and failures the stub can stage', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !['phone-320', 'desktop-1280'].includes(info.project.name),
      'behaviour is checked on one phone and one desktop',
    );
  });

  test('home and browse keep their page when api-public-read is down (REQ-ERR-001)', async ({
    page,
  }) => {
    await page.goto(`${WEB_DOWN_URL}/`);
    await expect(
      page.getByRole('heading', { level: 1, name: /Is God Real\?/ }),
    ).toBeVisible();
    await expect(
      page.getByText('Something went wrong. Please try again later.'),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.goto(`${WEB_DOWN_URL}/stories`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'God Stories' }),
    ).toBeVisible();
    await expect(
      page.getByText('Something went wrong. Please try again later.'),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('on Home’s photo, “Share your story” has a dark filling and a bright edge, in light and dark (REQ-BRW-094)', async ({
    page,
  }) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto('/');
      const look = await page
        .getByRole('main')
        .getByRole('link', { name: 'Share your story' })
        .evaluate((el) => {
          // Any colour notation, as red, green, blue and opacity.
          const rgba = (colour: string) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('no canvas');
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
          };
          const css = getComputedStyle(el);
          return {
            filling: rgba(css.backgroundColor),
            edge: rgba(css.borderTopColor),
          };
        });
      expect(Math.max(...look.filling.slice(0, 3))).toBeLessThan(30);
      expect(look.filling[3]).toBeGreaterThanOrEqual(0.79 * 255);
      expect(Math.min(...look.edge.slice(0, 3))).toBeGreaterThan(250);
      expect(look.edge[3]).toBeGreaterThanOrEqual(0.69 * 255);
    }
  });

  test('a story still shows when its related stories can’t load', async ({
    page,
  }) => {
    const response = await page.goto('/stories/related-down');
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Test story: related stories can’t load',
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Related stories', exact: true }),
    ).toHaveCount(0);
  });

  test('a story’s page shows its one text, with no quote above it, and nothing in its place when it has none (REQ-BRW-038)', async ({
    page,
  }) => {
    const main = page.getByRole('main');
    const text = main.locator('[data-story-text]');
    for (const [slug, words] of [
      ['test-story-walking-skeleton', /^This is test text, written to check/],
      ['video-story', /^Placeholder video story/],
      ['audio-story', /^Placeholder audio story/],
    ] as const) {
      await page.goto(`/stories/${slug}`);
      await expect(text.getByText(words)).toHaveCount(1);
      await expect(text.locator('blockquote')).toHaveCount(0);
      await expect(main.getByText('In their words')).toHaveCount(0);
    }
    await page.goto('/stories/aspect-test-landscape'); // a video with no text
    await expect(main.locator('iframe')).toBeVisible();
    await expect(text).toHaveCount(0);
    await expect(main.getByText('In their words')).toHaveCount(0);
  });

  test('a story and Greatest Story are read in the normal text colour, in light and dark (REQ-LOOK-054)', async ({
    page,
  }) => {
    for (const [scheme, colour] of [
      ['light', 'rgb(26, 26, 26)'],
      ['dark', 'rgb(240, 240, 242)'],
    ] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/stories/test-story-walking-skeleton');
      await expect(
        page.locator('[data-story-text]').getByText(/^This is test text/),
      ).toHaveCSS('color', colour);
      await page.goto('/greatest-story');
      // The first part's own text, not the page's intro.
      await expect(
        page.getByRole('main').locator('h2 + div > p').first(),
      ).toHaveCSS('color', colour);
    }
  });

  test('every kind of story ends with “Does this resonate?” and its way to Next steps (REQ-BRW-092)', async ({
    page,
  }) => {
    for (const slug of [
      'test-story-walking-skeleton',
      'video-story',
      'audio-story',
      'aspect-test-landscape', // no text
    ]) {
      await page.goto(`/stories/${slug}`);
      const resonate = page.getByRole('region', {
        name: 'Does this resonate?',
      });
      await expect(resonate).toContainText(
        'If this story has touched you, there are ways to keep exploring.',
      );
      await expect(
        resonate.getByRole('link', { name: 'Next steps' }),
      ).toHaveAttribute('href', '/next-steps');
    }
  });

  test('a story describes itself for search and share previews; no name shows as Anonymous', async ({
    page,
  }) => {
    await page.goto('/stories/browse-test-03'); // no byline name
    await expect(page).toHaveTitle(
      /^Browse test story 03: .* \| He Is Real Today$/,
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      /\/stories\/browse-test-03$/,
    );
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute(
      'content',
      'article',
    );
    const article = await page
      .locator('main script[type="application/ld+json"]')
      .evaluate((el) => JSON.parse(el.textContent ?? '{}'));
    expect(article).toMatchObject({
      '@type': 'Article',
      headline: expect.stringMatching(/^Browse test story 03: /),
    });
    expect(article.author).toBeUndefined();
    // The start of its one text, as on its card.
    expect(article.description).toMatch(
      /^This excerpt is long on purpose\. It is placeholder text /,
    );
    for (const meta of ['name="description"', 'property="og:description"'])
      await expect(page.locator(`meta[${meta}]`)).toHaveAttribute(
        'content',
        article.description,
      );
    await expect(page.getByRole('main').getByText('Anonymous')).toBeVisible();
  });

  test('Copy link copies the page’s address without its query; Instagram says to paste', async ({
    page,
    context,
    baseURL,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'Firefox has no clipboard permission to grant',
    );
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/stories/video-story?utm_source=x');
    const share = page.getByRole('button', { name: 'Share' });
    const status = page.getByRole('dialog').getByRole('status');

    await share.click();
    await page.getByRole('button', { name: /Copy link/ }).click();
    await expect(status).toHaveText('Link copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `${baseURL}/stories/video-story`,
    );

    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.getByRole('button', { name: /Instagram/ }).click();
    await expect(status).toHaveText('Link copied. Paste it in Instagram.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `${baseURL}/stories/video-story`,
    );
  });

  test('Copy link says so when the browser refuses the clipboard', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'clipboard', {
        get: () => ({
          writeText: () => Promise.reject(new DOMException('denied')),
        }),
      });
    });
    await page.goto('/stories/video-story');
    await page.getByRole('button', { name: 'Share' }).click();
    await page.getByRole('button', { name: /Copy link/ }).click();
    await expect(page.getByRole('dialog').getByRole('status')).toHaveText(
      'Couldn’t copy. Copy the address from your browser instead.',
    );
  });
});

/** A story of the test's own that can't be read until `answer`. */
async function storyDown(request: APIRequestContext) {
  const slug = `hide-test-${randomUUID()}`;
  const hook = async (path: string) =>
    expect(
      (await request.post(`${STUB_URL}/__test/${path}?slug=${slug}`)).status(),
    ).toBe(204);
  await hook('story');
  await hook('story-down');
  return { slug, answer: () => hook('story-up') };
}
const storyShown = (page: Page, slug: string) =>
  expect(
    page.getByRole('heading', { level: 1, name: `Hide test story ${slug}` }),
  ).toBeVisible();
const storyFailed = (page: Page) =>
  expect(
    page.getByRole('heading', { level: 1, name: 'Something went wrong' }),
  ).toBeVisible();

test.describe('a story that can’t be read', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'behaviour devices',
    );
  });

  test('Try again reads it again without loading the page anew: the same message with a new reference while it fails, then the story (REQ-ERR-001, REQ-ERR-008, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const { slug, answer } = await storyDown(request);
    await page.goto(`/stories/${slug}`);
    await storyFailed(page);
    // Gone with any full page load.
    await page.evaluate(() => Object.assign(window, { samePage: true }));
    const samePage = () => page.evaluate(() => 'samePage' in window);
    const reference = page.locator('main [data-reference-value]');
    const first = await reference.innerText();
    const tryAgain = page.getByRole('link', { name: 'Try again' });

    await tryAgain.click();
    await expect(reference).not.toHaveText(first);
    await storyFailed(page);
    await expect(tryAgain).toBeVisible();
    expect(await samePage()).toBe(true);

    await answer();
    await tryAgain.click();
    await storyShown(page, slug);
    await expect(
      page.getByRole('heading', { name: 'Something went wrong' }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/stories/${slug}$`));
    expect(await samePage()).toBe(true);
  });

  test('a screen reader hears each Try again that fails, the same words every time, then the story’s title (REQ-LOOK-046, REQ-ERR-001)', async ({
    page,
    request,
  }) => {
    const { slug, answer } = await storyDown(request);
    await page.goto(`/stories/${slug}`);
    await storyFailed(page);
    const tryAgain = page.getByRole('link', { name: 'Try again' });
    const region = page.locator('main [data-tried-again]');
    await expect(region).toHaveRole('alert');
    await expect(region).toHaveText('');
    const said = await recordAnnouncements(page, 'main [data-tried-again]');
    const MESSAGE = 'Something went wrong. Please try again later.';
    for (let tries = 1; tries <= 3; tries++) {
      await tryAgain.click();
      // Emptied first, so the same words are a change, which is what is announced.
      await expect
        .poll(async () => (await said()).filter(Boolean))
        .toEqual(Array(tries).fill(MESSAGE));
    }
    expect((await said()).length).toBeGreaterThanOrEqual(5);

    await answer();
    await tryAgain.click();
    await storyShown(page, slug);
    // Next's own announcer, as for any move to another page.
    await expect(page.locator('#__next-route-announcer__')).toContainText(
      `Hide test story ${slug}`,
    );
  });
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'one device');
  });

  // The header is in the page as it arrives, not swapped in by a script once its stream
  // lands: without that, no-JS visitors had no navigation and slow first paints showed the
  // page without its header, which then pushed everything down (an ipad-air-landscape flake).
  test('the header and its navigation are there, above the content', async ({
    page,
  }) => {
    for (const path of ['/', '/stories', '/stories/video-story', '/about']) {
      await page.goto(path);
      const header = page.getByRole('banner');
      await expect(header).toBeVisible();
      await expect(
        header.getByRole('link', { name: 'He Is Real Today, home' }),
      ).toBeVisible();
      await expect(
        header.getByRole('link', { name: 'Stories', exact: true }),
      ).toBeVisible();
      const top = async (role: 'banner' | 'main') =>
        (await page.getByRole(role).boundingBox())?.y ?? -1;
      expect(await top('banner')).toBeLessThan(await top('main'));
    }
  });

  test('a story that can’t be read: Try again is a link that loads it again (REQ-ERR-001)', async ({
    page,
    request,
  }) => {
    const { slug, answer } = await storyDown(request);
    await page.goto(`/stories/${slug}`);
    await storyFailed(page);
    await answer();
    await page.getByRole('link', { name: 'Try again' }).click();
    await storyShown(page, slug);
  });

  test('“Show more stories” links to the next page while there is one (REQ-BRW-029)', async ({
    page,
  }) => {
    await page.goto('/stories?pages=3');
    await expect(cards(page)).toHaveCount(45);
    await page.getByRole('link', { name: 'Show more stories' }).click();
    await expect(page).toHaveURL(/pages=4/);
    await expect(cards(page)).toHaveCount(54);
    await expect(page.getByText('You’ve seen every story here.')).toBeVisible();
  });

  // A URL rebuilds at most 10 pages (MAX_PAGES), so past 150 stories the link asked
  // for an 11th page, got 10 again and reloaded the same list.
  test('“Show more stories” still leads on past the 10 pages a link can rebuild, to the end (REQ-BRW-029)', async ({
    page,
  }) => {
    await page.goto('/stories?theme=many_test&pages=10');
    await expect(cards(page)).toHaveCount(150);
    await expect(cards(page).last()).toContainText('Many stories test 150');
    await page.getByRole('link', { name: 'Show more stories' }).click();
    await expect(cards(page).first()).toContainText('Many stories test 151');
    await expect(cards(page)).toHaveCount(15);
    await page.getByRole('link', { name: 'Show more stories' }).click();
    await expect(cards(page)).toHaveCount(20);
    await expect(cards(page).last()).toContainText('Many stories test 170');
    await expect(page.getByText('You’ve seen every story here.')).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Show more stories' }),
    ).toHaveCount(0);
  });
});
