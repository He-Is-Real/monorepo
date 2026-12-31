import { type ChildProcess, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, type Page, test } from './policy-watch';
import { TRY_AGAIN_LATER } from '../src/lib/try-again-later';
import {
  CACHED_TIMES,
  E2E_NOW,
  STUB_CACHED_PORT,
  STUB_CACHED_URL,
  stubBunny,
  WEB_CACHED_URL,
  WEB_PRIVACY_KEPT_PORT,
} from './servers';

// Page caching (Joel, 2026-11-21): a public page's saved copy is served for its time and never
// after it, even when the refresh fails (the reason for no CDN in dev: an old copy kept while the API is down).
// On the page-cache server only (production's column, with test times: home, About and the terms
// 1 hour, Stories and the privacy notice 1 second), whose stub port nothing else uses. Every other server runs dev's column.
//
// One device, in order: the tests share that port's hidden stories and its "failing" switch.

test.use({ baseURL: WEB_CACHED_URL });
test.describe.configure({ mode: 'serial' });

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop-1280', 'one device');
});

const hook = (page: Page, path: string) =>
  page.request.post(`${STUB_CACHED_URL}/__test/${path}`);

/** The first story card's address in `scope`, e.g. "/stories/some-slug". */
async function firstStory(page: Page, scope: string): Promise<string> {
  const href = await page
    .locator(`${scope} a[href^="/stories/"]`)
    .first()
    .getAttribute('href');
  if (!href) throw new Error('no story card');
  return href;
}

const card = (page: Page, href: string) =>
  page.getByRole('main').locator(`a[href="${href}"]`);

test('within its time, home is the saved copy, still noindex (REQ-BRW-056)', async ({
  page,
}) => {
  expect(CACHED_TIMES['/']).toBeGreaterThanOrEqual(3600);
  await page.goto('/');
  const href = await firstStory(page, 'section[aria-labelledby="newest"]');
  await hook(page, `hide?slug=${href.slice('/stories/'.length)}`);
  try {
    // The API no longer lists it, but home's copy is under an hour old.
    const again = await page.reload();
    await expect(card(page, href).first()).toBeVisible();
    // The proxy's header still reaches a saved page (dev isn't indexed).
    expect(again?.headers()['x-robots-tag']).toBe('noindex, nofollow');
  } finally {
    await hook(page, `show?slug=${href.slice('/stories/'.length)}`);
  }
});

test('after its time, Stories shows the change', async ({ page }) => {
  await page.goto('/stories');
  const href = await firstStory(page, 'main');
  await hook(page, `hide?slug=${href.slice('/stories/'.length)}`);
  try {
    await expect(async () => {
      await page.reload();
      await expect(card(page, href)).toHaveCount(0);
    }).toPass();
  } finally {
    await hook(page, `show?slug=${href.slice('/stories/'.length)}`);
  }
});

test('after its time, a failed refresh is "try again later", never the old copy (REQ-BRW-054, REQ-BRW-055)', async ({
  page,
}) => {
  await page.goto('/stories');
  const href = await firstStory(page, 'main');
  // The copy was saved by now; it has expired once its time (1 s) has passed.
  const saved = Date.now();
  await hook(page, 'fail');
  try {
    await expect
      .poll(() => Date.now() - saved, { intervals: [250] })
      .toBeGreaterThan(CACHED_TIMES['/stories'] * 1000 + 500);
    await page.reload();
    await expect(page.getByText(TRY_AGAIN_LATER)).toBeVisible();
    await expect(card(page, href)).toHaveCount(0);
  } finally {
    await hook(page, 'recover');
  }
  // The failed render wasn't saved: the next visit has the stories again.
  await page.reload();
  await expect(card(page, href).first()).toBeVisible();
});

test('a failed video lookup is never saved: the next visit plays the video (REQ-BRW-055)', async ({
  page,
}) => {
  // About's first visit on this server, with api-public-read failing: the placeholder, and no
  // copy kept (About's test time is an hour, so a kept copy would still show it below).
  expect(CACHED_TIMES['/about']).toBeGreaterThanOrEqual(3600);
  await hook(page, 'fail');
  try {
    await page.goto('/about');
    await expect(
      page.getByRole('main').getByText('Video coming soon'),
    ).toBeVisible();
  } finally {
    await hook(page, 'recover');
  }
  await page.reload();
  await expect(
    page.getByRole('main').getByTitle(/^Video: The heart behind He Is Real/),
  ).toBeVisible();
  // That copy had the video, so it was kept: the video stays while the API is down.
  await hook(page, 'fail');
  try {
    await page.reload();
    await expect(
      page.getByRole('main').getByTitle(/^Video: The heart behind He Is Real/),
    ).toBeVisible();
  } finally {
    await hook(page, 'recover');
  }
});

test('Get ready without its guides is never saved: it says so, and the next visit shows them (REQ-BRW-055, REQ-ERR-020)', async ({
  page,
}) => {
  await hook(page, 'fail?restarting');
  try {
    await page.goto('/get-ready');
    await expect(
      page.getByRole('main').locator('[data-restarting]'),
    ).toContainText('Our compute is currently restarting.');
  } finally {
    await hook(page, 'recover');
  }
  await page.goto('/get-ready');
  await expect(
    page.getByRole('main').getByText('Lighting', { exact: true }),
  ).toBeVisible();
});

test('while the database restarts, the privacy notice and terms say so with the countdown, and that page is never kept (REQ-ERR-020, REQ-ERR-031)', async ({
  page,
}) => {
  expect(CACHED_TIMES['/terms']).toBeGreaterThanOrEqual(3600);
  expect(CACHED_TIMES['/terms/versions/[number]']).toBeGreaterThanOrEqual(3600);
  const restarting = page.getByRole('heading', {
    level: 1,
    name: 'Our compute is currently restarting',
  });
  const estimate = page.getByRole('main').getByRole('status');
  // The terms' first visits on this server (nothing else here opens them), so nothing is kept
  // yet. Every page's header reads the privacy notice: wait out a saved read made before.
  const since = Date.now();
  await hook(page, 'fail?restarting');
  try {
    await expect
      .poll(() => Date.now() - since, { intervals: [250] })
      .toBeGreaterThan(CACHED_TIMES['/privacy'] * 1000 + 500);
    for (const path of ['/privacy', '/terms', '/terms/versions/1']) {
      await page.goto(path);
      await expect(restarting).toBeVisible();
      // The real clock runs: the stub's 61 seconds count down (restarting.e2e.ts checks how).
      await expect(estimate).toHaveText(
        /^Please try again in about [12] minutes?\.$/,
      );
      await expect(page.getByText(TRY_AGAIN_LATER)).toHaveCount(0);
      await expect(
        page.getByRole('main').locator('[data-reference]'),
      ).toHaveCount(1);
    }
  } finally {
    await hook(page, 'recover');
  }
  // The terms keep a copy for an hour: had the restart page been kept, it would still show.
  // (The privacy notice's copy here goes in a second: the next test keeps it for an hour.)
  for (const [path, version] of [
    ['/terms', null],
    ['/terms/versions/1', '1'],
  ] as const) {
    await page.goto(path);
    await expect(restarting).toHaveCount(0);
    const text = page.locator('[data-legal-document]');
    await expect(text).toBeVisible();
    if (version)
      await expect(text).toHaveAttribute('data-legal-version', version);
  }
});

/** Stops a process this file started and waits for it to exit. */
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill();
  await exited;
}

test('while the database restarts, the privacy notice says so, and that answer is never kept for its hour (REQ-ERR-020, REQ-ERR-031)', async ({
  page,
}) => {
  // A server of this test's own that keeps only the privacy notice, for an hour: its first
  // visit is below, during the restart, so no good copy was kept before it, and a kept restart
  // answer would still be there after recovery. (/health renders no page, so no header.)
  const url = `http://localhost:${WEB_PRIVACY_KEPT_PORT}`;
  const server = spawn(
    process.execPath,
    [resolve(__dirname, '../dist/apps/web/server.js')],
    {
      env: {
        ...process.env,
        PORT: String(WEB_PRIVACY_KEPT_PORT),
        HOSTNAME: '127.0.0.1',
        API_PUBLIC_READ_URL: `http://127.0.0.1:${STUB_CACHED_PORT}`,
        SITE_URL: url,
        SITE_ENVIRONMENT: 'prod',
        E2E_FIXTURES: 'true',
        E2E_NOW,
        ...stubBunny(STUB_CACHED_PORT),
        E2E_PAGE_CACHE: JSON.stringify({ '/privacy': 3600 }),
      },
      stdio: 'ignore',
    },
  );
  try {
    await expect
      .poll(
        async () =>
          (await fetch(`${url}/health`).catch(() => undefined))?.status,
        { timeout: 30_000 },
      )
      .toBe(200);
    const restarting = page.getByRole('heading', {
      level: 1,
      name: 'Our compute is currently restarting',
    });
    await hook(page, 'fail?restarting');
    try {
      await page.goto(`${url}/privacy`);
      await expect(restarting).toBeVisible();
      await expect(page.getByRole('main').getByRole('status')).toHaveText(
        /^Please try again in about [12] minutes?\.$/,
      );
    } finally {
      await hook(page, 'recover');
    }
    await page.goto(`${url}/privacy`);
    await expect(restarting).toHaveCount(0);
    await expect(page.locator('[data-legal-document]')).toBeVisible();
  } finally {
    await stop(server);
  }
});
