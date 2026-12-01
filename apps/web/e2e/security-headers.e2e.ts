import { type APIResponse, expect, test } from '@playwright/test';

// The website's security headers (Joel, HDR-1 and HDR-2, 1 Dec 2026), set by proxy.ts on every
// answer: pages, the not-found page, a crash, /health and build files. One device: none of this
// depends on the screen.

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop-1280', 'one device');
});

function expectSecurityHeaders(res: APIResponse, path: string) {
  const h = res.headers();
  const where = `${path} (${res.status()})`;
  expect(h['content-security-policy'], where).toBe("frame-ancestors 'none'");
  expect(h['x-frame-options'], where).toBe('DENY');
  expect(h['x-content-type-options'], where).toBe('nosniff');
  expect(h['referrer-policy'], where).toBe('strict-origin-when-cross-origin');
  expect(h['cross-origin-opener-policy'], where).toBe(
    'same-origin-allow-popups',
  );
  const permissions = h['permissions-policy'] ?? '';
  for (const off of ['camera=()', 'microphone=()', 'geolocation=()', 'usb=()'])
    expect(permissions, where).toContain(off);
  // What the Bunny player frames are given through `allow` stays at its default.
  for (const kept of [
    'fullscreen',
    'picture-in-picture',
    'encrypted-media',
    'autoplay',
  ])
    expect(permissions, where).not.toContain(kept);
  expect(h['x-powered-by'], where).toBeUndefined();
  expect(h['strict-transport-security'], where).toBeUndefined();
}

test('every answer carries the security headers, errors, /health and build files included (REQ-LOOK-049)', async ({
  request,
}) => {
  const home = await request.get('/');
  expect(home.status()).toBe(200);
  expectSecurityHeaders(home, '/');
  const script = (await home.text()).match(/\/_next\/static\/[^"']+\.js/)?.[0];
  expect(script).toBeDefined();

  const paths = [
    '/stories',
    '/no-such-page',
    // The page that fails to render, as any crash does.
    '/something-went-wrong',
    '/health',
    '/favicon.ico',
    script as string,
  ];
  for (const path of paths) {
    const res = await request.get(path);
    expectSecurityHeaders(res, path);
  }
  expect((await request.get('/no-such-page')).status()).toBe(404);
});

test('another website cannot show a page inside a frame (REQ-LOOK-049)', async ({
  page,
  baseURL,
}) => {
  // A page from another site (about:blank stands for it) frames the About page.
  const framed = `${baseURL}/about`;
  await page.setContent(`<iframe src="${framed}" title="framed"></iframe>`);
  const frame = page.frameLocator('iframe[title="framed"]');
  // The browser refuses to show it: none of the page's content appears in the frame.
  await page.waitForLoadState('load');
  await expect(frame.getByRole('heading', { level: 1 })).toHaveCount(0);
  // The same page loads normally on its own.
  await page.goto('/about');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
});
