import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';
import { SCREENSHOT_DEVICES } from './devices';
import { WEB_SIGNED_IN_URL } from './servers';

// Shared by the e2e suites: screenshots, the no-sideways-scroll check and 44 px targets.

export const MIN_TARGET = 44;
/**
 * Measured sizes come back as floats: a 44 px box can read 43.99997 px (layout units and
 * transforms, e.g. the open select list's slide-in). Allow that rounding only; a 43.9 px
 * target still fails.
 */
const SUBPIXEL = 0.01;
/** Asserts a measured width or height is a 44 px target, allowing sub-pixel rounding only. */
export function expectAtLeastTarget(size: number | undefined, what = 'target') {
  expect(
    size ?? 0,
    `${what} is at least ${MIN_TARGET} px`,
  ).toBeGreaterThanOrEqual(MIN_TARGET - SUBPIXEL);
}
/**
 * The header's button for the signed-in person's account: from 640 px their account menu's, on
 * phones the one menu button, which holds their account too (PH1).
 */
export const accountButton = (page: Page) =>
  page.getByRole('button', { name: /^(Account|Menu and account): / });

/** Opens the account's links and Sign out, and returns what holds them. */
export async function openAccountMenu(page: Page): Promise<Locator> {
  await accountButton(page).click();
  const menu = page
    .getByRole('dialog', { name: 'Account' })
    .or(page.locator('[data-mobile-nav] > div:visible'));
  await expect(menu).toContainText('Signed in as');
  return menu;
}

/**
 * Makes the browser look signed in to web's server, as Clerk's own cookie does, so it holds the
 * room of a signed-in header (signed-in-hint.ts). It signs nobody in.
 */
export const looksSignedIn = (context: BrowserContext, url: string) =>
  context.addCookies([
    { name: '__client_uat', value: '1764672000', url: new URL(url).origin },
  ]);

export async function shots(
  page: Page,
  project: string,
  scheme: string,
  name: string,
  { signedIn = false }: { signedIn?: boolean } = {},
) {
  // T8: images to look at, on 4 sizes only (dark on the smallest and 1280), nothing compares
  // them, and the CI artifact stays small.
  if (!SCREENSHOT_DEVICES.includes(project)) return;
  if (scheme === 'dark' && !['phone-320', 'desktop-1280'].includes(project))
    return;
  // The full header in every screenshot (Sign in, a link to the sign-in page; or the account).
  await expect(
    signedIn
      ? accountButton(page)
      : page.getByRole('link', { name: 'Sign in' }),
  ).toBeVisible();
  // JPEG: a fraction of PNG's size, plenty to look at (the CI artifact stays small).
  await page.screenshot({
    path: `test-output/e2e/screenshots/${project}/${scheme}-${name}.jpg`,
    fullPage: true,
    type: 'jpeg',
    scale: 'css',
    quality: 50,
  });
}

/**
 * Text at 200% (WCAG 1.4.4): a reader's text-size setting scales rem, and so does a 200% root
 * font size. Call before page.goto. Like a reader's setting, it is there from the page's first
 * layout: the style goes in as soon as the page has a head, before anything is drawn, never
 * part-way through loading (added at DOMContentLoaded, the header once stayed laid out for
 * normal text under 200% text on CI).
 */
export const enlargeText = (page: Page, percent = 200) =>
  page.addInitScript((size) => {
    const enlarge = () => {
      const style = document.createElement('style');
      style.textContent = `html { font-size: ${size}% !important; }`;
      document.head.prepend(style);
    };
    if (document.head) return enlarge();
    const watch = new MutationObserver(() => {
      if (!document.head) return;
      watch.disconnect();
      enlarge();
    });
    watch.observe(document, { childList: true, subtree: true });
  }, percent);

/** Waits for the page's web fonts: until then text is in the fallback font, at other widths. */
export const fontsLoaded = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
  });

export async function expectNoHorizontalOverflow(page: Page) {
  // Compare with the device's width, not window.innerWidth: mobile browsers widen the layout
  // viewport (zoom out) to fit content that overflows, which would hide the problem.
  const deviceWidth = page.viewportSize()?.width ?? 0;
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(innerWidth, 'the page zoomed out to fit overflowing content').toBe(
    deviceWidth,
  );
  expect(scrollWidth, 'page is wider than the viewport').toBeLessThanOrEqual(
    deviceWidth,
  );
}

/**
 * No word in a tag, a status badge, a table heading or the share page's steps is split across lines, measured from each
 * word's own line boxes. A word may break only when it is wider than its room: an equal share of its
 * table's width, or else its list, paragraph or card. (A narrow column is no excuse: the column is
 * what goes wrong.) A hyphen or slash is a fair place to break.
 */
export async function expectWholeWords(page: Page, where: string) {
  await fontsLoaded(page);
  const { words, split } = await page.evaluate(() => {
    const split: string[] = [];
    let words = 0;
    const labels = document.querySelectorAll(
      'main [data-slot=tag], main [data-slot=status-badge], main th, main nav[aria-label=Steps] button',
    );
    for (const label of Array.from(labels)) {
      if (label.getClientRects().length === 0) continue; // not displayed
      const table = label.closest('table');
      const inTable = label.closest('th, td');
      const room =
        table && inTable && getComputedStyle(inTable).display === 'table-cell'
          ? table.clientWidth / (inTable.parentElement?.children.length ?? 1)
          : (label.parentElement?.closest('ul, ol, p, dd, td, article')
              ?.clientWidth ?? 0);
      const texts = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        for (const m of (text.nodeValue ?? '').matchAll(
          /[^\s/\u2010-\u2014-]+/g,
        )) {
          const range = document.createRange();
          range.setStart(text, m.index);
          range.setEnd(text, m.index + m[0].length);
          const boxes = Array.from(range.getClientRects());
          words += 1;
          const lines = new Set(boxes.map((b) => Math.round(b.top))).size;
          const width = boxes.reduce((sum, b) => sum + b.width, 0);
          if (lines > 1 && width <= room)
            split.push(`“${m[0]}” on ${lines} lines`);
        }
      }
    }
    return { words, split };
  });
  expect(words, `there are labels to check: ${where}`).toBeGreaterThan(0);
  expect(split, `words split across lines: ${where}`).toEqual([]);
}

export async function expectTarget(page: Page, locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expectAtLeastTarget(box?.height, 'height');
  expectAtLeastTarget(box?.width, 'width');
  // Fully inside the viewport horizontally.
  const width = page.viewportSize()?.width ?? 0;
  expect(
    (box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width,
  ).toBe(true);
}

/**
 * Every visible link, button and form control in the header, main content and footer is at
 * least 44 × 44 px (apps/web/AGENTS.md). A card's title link is stretched over the whole card, so cards are
 * measured instead. Elements hidden at this width (display: none) are skipped.
 */
export async function expectAllTargets(page: Page) {
  const small = await page.evaluate((min) => {
    const out: string[] = [];
    const scope = document.querySelectorAll(
      'header a, header button, header select, header input, main a, main button, main select, main input:not([type=hidden]), main summary, main article, footer a, footer button',
    );
    for (const el of Array.from(scope)) {
      if (el.tagName !== 'ARTICLE' && el.closest('article')) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue; // not displayed
      if (el.closest('.sr-only') || el.classList.contains('sr-only')) continue;
      // Hidden from everyone and out of the tab order (e.g. the drop-down's hidden form field).
      if (
        el.closest('[aria-hidden="true"]') &&
        el.getAttribute('tabindex') === '-1'
      )
        continue;
      if (r.width < min || r.height < min)
        out.push(
          `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(r.width)}×${Math.round(r.height)}`,
        );
    }
    return out;
  }, MIN_TARGET - SUBPIXEL);
  expect(small, 'targets smaller than 44 × 44 px').toEqual([]);
}

/**
 * Waits until the browser has told every IntersectionObserver what it sees of the list's end
 * (`[data-near-end]`, use-near-end.ts) and the page has rendered what it does about it: an
 * observer made now reports in the same round as any the page already had, then two frames.
 * For checking that nothing loads: a load the page would start has started by then. Returns
 * whether the end is near (within use-near-end.ts's 800 px).
 */
export async function nearEndSettled(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        const end = document.querySelector('[data-near-end]');
        if (!end) throw new Error('No [data-near-end] on the page');
        const observer = new IntersectionObserver(
          ([entry]) => {
            observer.disconnect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => done(!!entry?.isIntersecting)),
            );
          },
          { rootMargin: '0px 0px 800px 0px' },
        );
        observer.observe(end);
      }),
  );
}

/**
 * Opening Stories from further down another page shows its top at once: never a place further
 * down the list that then glides up, loading more stories on the way. `watchStoriesOpening` goes
 * before the press, the check it returns after it.
 */
export async function watchStoriesOpening(page: Page) {
  await page.evaluate(() => {
    const tops: number[] = [];
    (window as unknown as { storiesTops: number[] }).storiesTops = tops;
    // Every frame with the list in the page: where its heading is on the screen. Not how far the
    // page is scrolled: Next leaves that alone when the new page's top is on screen already.
    const look = () => {
      const heading = document
        .querySelector('[data-near-end]')
        ?.closest('main')
        ?.querySelector('h1');
      if (heading?.getClientRects().length)
        tops.push(Math.round(heading.getBoundingClientRect().top));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const loads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/more-stories')) loads.push(request.url());
  });
  return async (url: string) => {
    await expect(page.locator('main ul.masonry > li').first()).toBeVisible();
    await nearEndSettled(page);
    const tops = await page.evaluate(
      () => (window as unknown as { storiesTops: number[] }).storiesTops,
    );
    expect(tops.length, 'frames with the list in the page').toBeGreaterThan(0);
    expect(
      Math.min(...tops),
      'highest the Stories heading was: above the screen if negative',
    ).toBeGreaterThanOrEqual(0);
    expect(loads, 'more stories loaded').toEqual([]);
    await expect(page).toHaveURL(url);
  };
}

/**
 * Records what a live region (a list's "loaded" one unless `region` says another) says, each
 * change in turn, from now on. Read with the function returned. Screen readers announce a change only, so a
 * page loaded after another must take it through something else (empty) and back.
 */
export async function recordAnnouncements(
  page: Page,
  region = 'main [data-more-loaded]',
) {
  await page.locator(region).evaluate((el) => {
    const said: string[] = [];
    (window as unknown as { announced: string[] }).announced = said;
    new MutationObserver(() => {
      const text = el.textContent ?? '';
      if (said.at(-1) !== text) said.push(text);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { announced: string[] }).announced,
    );
}

/**
 * From the next page load on, counts the page's own `fetch` calls (api-user's client, Next's
 * server actions and navigations) and the answers it has taken in: read in full (or the call
 * failed), then one task more, so what the page does with an answer in the same round has run.
 * Call before the page loads; `fetchesTakenIn` then waits for them.
 */
export async function countFetches(page: Page) {
  await page.addInitScript(() => {
    const count = { started: 0, takenIn: 0 };
    (window as unknown as { e2eFetches: typeof count }).e2eFetches = count;
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      count.started += 1;
      const answer = original(input, init);
      // Registered before the page's own handlers, so the body can still be read.
      answer
        .then((res) => res.clone().text())
        .catch(() => undefined)
        .then(() => setTimeout(() => (count.takenIn += 1), 0));
      return answer;
    };
  });
}

/**
 * Waits until the page has taken in the answer to every fetch it started (`countFetches`), then
 * two frames for React to render what it set: the positive signal to wait for before checking
 * that something did not happen.
 */
export async function fetchesTakenIn(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const count = (
          window as unknown as {
            e2eFetches: { started: number; takenIn: number };
          }
        ).e2eFetches;
        return count.started - count.takenIn;
      }),
    )
    .toBe(0);
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}

/**
 * The box is focused and nothing (a sticky bar) covers it: the element at its centre is the
 * box itself (Codex review of #237).
 */
export async function expectFocusedAndUncovered(box: Locator) {
  await expect(box).toBeFocused();
  await expect
    .poll(() =>
      box.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          ) === el
        );
      }),
    )
    .toBe(true);
}

// The site's drop-down (`Select`, libs/web-ui) is a native <select> on touch screens (and before
// the page's JavaScript runs), and Radix's themed list on a computer once it has. These work
// with either, by what a person sees: the option labels.

/** Which form the device gets once the page has hydrated (U3: touch screens keep the native). */
async function themedSelect(control: Locator) {
  const touch = await control
    .page()
    .evaluate(() => matchMedia('(hover: none), (pointer: coarse)').matches);
  if (touch) {
    await expect(control).toHaveAttribute('data-slot', 'select-native');
    return false;
  }
  // Waits for hydration: the native select is replaced by the themed list's button.
  await expect(control).toHaveAttribute('data-slot', 'select-trigger');
  return true;
}

/** Chooses an option by its label, by mouse on a computer (as a person would). */
export async function chooseOption(control: Locator, label: string | RegExp) {
  if (!(await themedSelect(control))) {
    const option = control.locator('option', {
      hasText: typeof label === 'string' ? undefined : label,
    });
    const value =
      typeof label === 'string'
        ? { label }
        : ((await option.first().getAttribute('value')) ?? '');
    await control.selectOption(value);
    return;
  }
  await control.click();
  const list = control.page().getByRole('listbox');
  await list
    .getByRole('option', {
      name: label,
      exact: typeof label === 'string' ? true : undefined,
    })
    .click();
  await expect(list).toHaveCount(0);
}

/** The label of the chosen option. */
export async function expectChosen(control: Locator, label: string) {
  await expect
    .poll(() =>
      control.evaluate((el) =>
        el instanceof HTMLSelectElement
          ? (el.selectedOptions[0]?.text ?? '')
          : (el.querySelector('[data-slot="select-value"]')?.textContent ?? ''),
      ),
    )
    .toBe(label);
}

/** Every option's label, in order (on a computer: opens the list, reads it and closes it). */
export async function optionLabels(control: Locator) {
  if (!(await themedSelect(control)))
    return control.locator('option').allTextContents();
  await control.click();
  const list = control.page().getByRole('listbox');
  const labels = await list.getByRole('option').allTextContents();
  await control.page().keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  return labels;
}

/**
 * The Stories page's filters (Joel 2026-11-20): on a computer, the column beside the
 * stories; on tablets and phones, the Filters panel, opened here. The controls are in the
 * server's page (the "Favourites only" switch too), but a press before the page's
 * JavaScript has taken them over does nothing, so this waits for something that shows it has:
 * - the panel: the Filters button opens it (pressed again, if the first press came too early);
 * - the column, on a mouse or trackpad: Format's library Select has turned into its themed list
 *   (the server's page has the plain one). Touch screens keep the plain one, so with the column
 *   (landscape tablets) there is nothing to wait for; tests press filters on desktop-1280 only.
 */
export async function browseFilters(page: Page): Promise<Locator> {
  const button = page.getByRole('button', { name: /^Filters/ });
  if (!(await button.isVisible())) {
    const column = page.getByRole('complementary', { name: 'Filters' });
    const touch = await page.evaluate(
      () => matchMedia('(hover: none), (pointer: coarse)').matches,
    );
    if (!touch)
      await expect(
        column.getByLabel('Format', { exact: true }),
      ).toHaveAttribute('data-slot', 'select-trigger');
    return column;
  }
  const panel = page.getByRole('dialog', { name: 'Filters' });
  await expect(async () => {
    if (!(await panel.isVisible())) await button.click({ timeout: 1000 });
    await expect(panel).toBeVisible({ timeout: 1000 });
  }).toPass();
  return panel;
}

/**
 * How many story columns the Stories page (and Favourites only) shows on this screen: 3 from
 * 1024 px, 2 from 640 px, 1 below, whatever the text size (Joel, 2026-11-07/08); but beside the
 * filters column, 2 until the block holding the filters and stories is 70rem wide (Joel
 * 2026-11-21). The column shows while the screen is at least 64rem and that block at least 50rem.
 * The block (browse-view.tsx): the site's content (1200 px less the page's padding)
 * until the page's content is 87.5rem; then 1200 px + 12.5rem (the filters beside a list as wide as
 * the site's content); from 105rem, 1200 px + 30rem (a matching empty column on the right). The
 * page's content is the screen less 2.5rem of padding a side. `text` is the reader's text setting in px.
 * Playwright's screens have no scrollbar.
 */
export function storiesColumns(width: number, text = 16): number {
  if (width < 640) return 1;
  if (width < 1024) return 2;
  // The column also needs the screen at least 64rem (`lg`), and a reader's text setting scales
  // that too: at 20 px text it starts at 1280 px.
  if (width < 64 * text) return 3;
  // The page's padding is 1rem a side, 2.5rem from `sm` (40rem, scaled by the text setting too).
  const padding = width >= 40 * text ? 5 * text : 2 * text;
  const page = width - padding;
  const block =
    page >= 105 * text
      ? Math.min(page, 1200 + 30 * text)
      : page >= 87.5 * text
        ? Math.min(page, 1200 + 12.5 * text)
        : Math.min(page, 1200 - padding);
  const content = block / text;
  return content >= 50 && content < 70 ? 2 : 3;
}

/** Closes the Stories page's Filters panel with "Show stories", if it's open. */
export async function closeBrowseFilters(page: Page) {
  const panel = page.getByRole('dialog', { name: 'Filters' });
  if (!(await panel.isVisible())) return;
  await panel.getByRole('button', { name: 'Show stories' }).click();
  await expect(panel).toBeHidden();
}

/**
 * The reader's text-size setting in the browser (Chrome's Settings > Appearance > Font size:
 * "Large" is 20 px), as CDP sets it: rem grows, the screen's width stays. Chromium only.
 */
export async function textSetting(page: Page, px: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: px } });
  await page.evaluate(() => document.fonts.ready);
}

/**
 * The "not found" page, told to search engines as not to be indexed. With saved pages on
 * (Joel, 2026-11-21) Next.js sends a page's shell before the page decides it doesn't
 * exist, so the status stays 200: the robots meta tag is what keeps it out of search results.
 */
export async function expectNotFoundPage(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'We couldn’t find that page' }),
  ).toBeVisible();
  await expect(
    page.locator('meta[name="robots"][content*="noindex"]').first(),
  ).toBeAttached();
}

/**
 * A message about our side, as an element's whole text: `message`, then its reference line
 * (every error has one): "Reference: <a UUID v7> Copy". Nothing else.
 */
export function withReference(message: string): RegExp {
  const escaped = message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `^${escaped}Reference: [0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} Copy$`,
  );
}

/**
 * The reference shown for a call (REQ-ERR-010): the trace id its `traceparent` header carried,
 * written as a UUID. The API's log line for that call has the same one.
 */
export function referenceOfTrace(traceparent: string | undefined): string {
  const traceId = /^00-([0-9a-f]{32})-[0-9a-f]{16}-0[01]$/.exec(
    traceparent ?? '',
  )?.[1];
  expect(traceId, `a traceparent: ${traceparent}`).toBeDefined();
  return (traceId ?? '').replace(
    /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
    '$1-$2-$3-$4-$5',
  );
}

/** Answers `url` with an API's problem, for the methods in `only` (every one without it). */
export const failWith = (
  page: Page,
  url: string,
  problem: Record<string, unknown> & { status: number },
  only?: string,
) =>
  page.route(url, (route) => {
    const method = route.request().method();
    return method === 'OPTIONS' || (only !== undefined && method !== only)
      ? route.fallback()
      : route.fulfill({
          status: problem.status,
          contentType: 'application/problem+json',
          headers: {
            'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
          },
          body: JSON.stringify({ type: 'about:blank', ...problem }),
        });
  });

/** The two boxes of the step before a first story (SP1): the page's own, not words in a text. */
export const STORY_BOXES = {
  consent: /I agree to the testimony consent/,
  principles: /I have read and will follow the sharing principles/,
};

/** Ticks both boxes of the step before a first story. */
export async function tickStoryBoxes(page: Page) {
  for (const words of Object.values(STORY_BOXES))
    await page.locator('label').filter({ hasText: words }).click();
}
