import { randomUUID } from 'node:crypto';
import { type Locator, expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { WEB_SIGNED_IN_URL } from './servers';

// Which links Next fetches ahead of a visit (site-link.tsx). Every fetch counts towards the
// visitor's page limit (proxy.ts), so a whole visit must stay cheap. Next fetches nothing ahead in
// dev mode: only the built site shows this.

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
});

/** The pages this browser fetches ahead from now on, by path. */
function watchPreloads(page: Page): Set<string> {
  const paths = new Set<string>();
  page.on('request', (r) => {
    if (r.headers()['next-router-prefetch'])
      paths.add(new URL(r.url()).pathname);
  });
  return paths;
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 640;

async function openMenu(page: Page): Promise<Locator> {
  if (!isPhone(page))
    return page.getByRole('navigation', { name: 'Main navigation' });
  // The button, not the disclosure it replaces: the page's JavaScript runs.
  await page.locator('button', { hasText: 'Menu' }).tap();
  const menu = page.getByRole('navigation', { name: 'Menu' });
  await expect(menu).toBeVisible();
  return menu;
}

/**
 * Brings `link` into view and waits until the browser has told every IntersectionObserver so
 * (Next's reaches 200 px past the screen): one made now reports in the same round or a later one.
 * What the page fetches for it has been asked for by then.
 */
async function comeIntoView(link: Locator) {
  await link.scrollIntoViewIfNeeded();
  await link.evaluate(
    (element) =>
      new Promise<void>((done) => {
        const observer = new IntersectionObserver(([entry]) => {
          if (!entry.isIntersecting) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        });
        observer.observe(element);
      }),
  );
}

async function comeIntoViewAll(links: Locator) {
  for (const link of await links.all()) await comeIntoView(link);
}

test('of the menu, footer and Donate links, only Stories and Share are fetched when they come into view (REQ-LIM-032)', async ({
  page,
}) => {
  const preloads = watchPreloads(page);
  await page.goto('/');
  // Both are in home's first screen, so the page's JavaScript runs once they are fetched.
  await expect.poll(() => [...preloads].sort()).toEqual(['/share', '/stories']);

  const menu = await openMenu(page);
  await expect(menu.getByRole('link', { name: 'About' })).toBeVisible();
  await comeIntoViewAll(menu.getByRole('link'));
  if (isPhone(page)) await page.keyboard.press('Escape');
  await comeIntoViewAll(
    page.getByRole('main').getByRole('link', { name: /^Give / }),
  );
  await comeIntoViewAll(page.getByRole('contentinfo').getByRole('link'));
  expect([...preloads].sort()).toEqual(['/share', '/stories']);
});

test('the logo, the staff menu’s links and the Admin link are not fetched when they come into view, only when pointed at (REQ-LIM-032)', async ({
  page,
}) => {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    `admin-${randomUUID().slice(0, 8)}`,
  );
  const preloads = watchPreloads(page);
  await page.goto(`${WEB_SIGNED_IN_URL}/admin`);
  const staffMenu = page.getByRole('navigation', { name: 'Admin pages' });
  await expect(staffMenu.getByRole('link')).toHaveCount(8);
  await comeIntoViewAll(staffMenu.getByRole('link'));
  await comeIntoView(
    (await openMenu(page)).getByRole('link', { name: 'Admin' }),
  );
  await expect(page.locator('header a[href="/"]').first()).toBeInViewport();
  const others = () =>
    [...preloads].filter((path) => !['/share', '/stories'].includes(path));
  expect(others()).toEqual([]);

  if (isPhone(page)) await page.keyboard.press('Escape');
  const themes = staffMenu.getByRole('link', { name: 'Themes' });
  if (isPhone(page)) await themes.dispatchEvent('touchstart');
  else await themes.hover();
  await expect.poll(others).toEqual(['/admin/themes']);
});

test('pointing at a link, reaching it with the keyboard and starting to tap it each fetch its page (REQ-LIM-032)', async ({
  page,
}) => {
  const preloads = watchPreloads(page);
  await page.goto('/');
  await expect.poll(() => [...preloads].sort()).toEqual(['/share', '/stories']);
  const fetched = (path: string) =>
    expect.poll(() => [...preloads], `${path} is fetched`).toContain(path);

  const menu = await openMenu(page);
  const about = menu.getByRole('link', { name: 'About' });
  if (isPhone(page)) await about.dispatchEvent('touchstart');
  else await about.hover();
  await fetched('/about');
  expect([...preloads].sort()).toEqual(['/about', '/share', '/stories']);

  // By keyboard, from Stories: past About, on to FAQs.
  await menu.getByRole('link', { name: 'Stories' }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(menu.getByRole('link', { name: 'FAQs' })).toBeFocused();
  await fetched('/faqs');
  if (isPhone(page)) await page.keyboard.press('Escape');

  const footer = page.getByRole('contentinfo');
  for (const [link, path] of [
    [page.getByRole('link', { name: 'Give once' }), '/donate'],
    [footer.getByRole('link', { name: 'Terms' }), '/terms'],
    [footer.getByRole('link', { name: 'How we use cookies' }), '/privacy'],
  ] as const) {
    expect([...preloads]).not.toContain(path);
    if (isPhone(page)) await link.dispatchEvent('touchstart');
    else await link.hover();
    await fetched(path);
  }
});

/**
 * Next's build output and the site's own public files: what proxy.ts doesn't count
 * (REQ-LIM-015).
 */
const UNCOUNTED =
  /^\/(?:_next\/(?:static|image)\/|favicon\.ico$|logo\.png$|hero-backdrop\.webp$)/;

test('a whole visit costs about 12 counted requests (REQ-LIM-032)', async ({
  page,
  baseURL,
}) => {
  const counted: string[] = [];
  page.on('request', (r) => {
    const { origin, pathname } = new URL(r.url());
    if (origin === baseURL && !UNCOUNTED.test(pathname)) counted.push(r.url());
  });
  const preloads = watchPreloads(page);
  const press = (link: Locator) => (isPhone(page) ? link.tap() : link.click());
  const goTo = async (name: string, heading: string | RegExp) => {
    await press((await openMenu(page)).getByRole('link', { name }));
    await expect(
      page.getByRole('heading', { level: 1, name: heading }),
    ).toBeVisible();
  };

  await page.goto('/');
  await expect.poll(() => [...preloads].sort()).toEqual(['/share', '/stories']);
  await comeIntoViewAll(page.getByRole('main').getByRole('link'));
  await comeIntoViewAll(page.getByRole('contentinfo').getByRole('link'));
  await goTo('Stories', /stories/i);
  await goTo('About', 'The heart behind He Is Real');
  await goTo('Stories', /stories/i);
  const cards = page.locator('main ul.masonry > li');
  await press(cards.first().getByRole('link').first());
  await expect(page).toHaveURL(/\/stories\/[^/]+$/);
  await expect(page.getByRole('article').first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/stories$/);
  const before = await cards.count();
  await comeIntoView(cards.last());
  await expect.poll(() => cards.count()).toBeGreaterThan(before);

  expect(counted.length, counted.join('\n')).toBeLessThanOrEqual(14);
});
