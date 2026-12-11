import { type APIResponse, expect, test } from './policy-watch';
import { STUB_PORT, STUB_USER_URL, WEB_SIGNED_IN_PORT } from './servers';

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
  for (const off of ['geolocation=()', 'usb=()'])
    expect(permissions, where).toContain(off);
  // The share page's recorder (BR1): our own site only, never other sites' embedded content.
  for (const self of ['camera=(self)', 'microphone=(self)'])
    expect(permissions, where).toContain(self);
  // What the Bunny player frames are given through `allow` stays at its default.
  for (const kept of [
    'fullscreen',
    'picture-in-picture',
    'encrypted-media',
    'autoplay',
  ])
    expect(permissions, where).not.toContain(kept);
  // The full page policy (HDR-3) only reports for now; framing stays refused by the line above.
  expect(h['content-security-policy-report-only'], where).toMatch(
    /^default-src 'self'; script-src 'self' 'unsafe-inline' /,
  );
  expect(h['content-security-policy-report-only'], where).not.toContain(
    'frame-ancestors',
  );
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

/** The page policy's directives, by name, from its header. */
function policy(res: APIResponse): Record<string, string[]> {
  const header = res.headers()['content-security-policy-report-only'] ?? '';
  return Object.fromEntries(
    header.split('; ').map((d) => {
      const [name, ...sources] = d.split(' ');
      return [name, sources];
    }),
  );
}

test('the page policy names only the sites the pages use, with this environment’s addresses, and no report address (REQ-DIR-033, REQ-DIR-034)', async ({
  request,
}) => {
  // The signed-in server: its browser calls api-user and api-admin (both the stub api-user).
  const res = await request.get(
    `http://localhost:${WEB_SIGNED_IN_PORT}/donate`,
  );
  expect(res.status()).toBe(200);
  const media = `http://127.0.0.1:${STUB_PORT}`;
  expect(policy(res)).toEqual({
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      "'unsafe-inline'",
      'https://*.protect.clerk.com',
      'https://challenges.cloudflare.com',
      'https://js.stripe.com',
      'https://*.js.stripe.com',
    ],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': [
      "'self'",
      'blob:',
      // Clerk's sign-in draws small data: images (found by the dev behaviour suite's policy watch, HDR-4).
      'data:',
      'https://img.clerk.com',
      media,
      STUB_USER_URL,
    ],
    'media-src': ["'self'", 'blob:'],
    'font-src': ["'self'"],
    'connect-src': [
      "'self'",
      STUB_USER_URL,
      'https://*.protect.clerk.com:*',
      'https://api.stripe.com',
      'https://video.bunnycdn.com',
    ],
    'frame-src': [
      media,
      'https://challenges.cloudflare.com',
      'https://js.stripe.com',
      'https://*.js.stripe.com',
      'https://hooks.stripe.com',
    ],
    'worker-src': ["'self'", 'blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
  });
  // No report address: the tests catch refusals instead (HDR-4, REQ-DIR-034).
  expect(res.headers()['content-security-policy-report-only']).not.toMatch(
    /report-(uri|to)/,
  );
});

test('our own pages may use the camera and microphone; another site’s frame in them may not, even when asked for (BR1)', async ({
  page,
}) => {
  // A frame from the Bunny player's address (the page policy allows it), answered here.
  const player = `http://127.0.0.1:${STUB_PORT}/embed/camera-check`;
  await page.route(player, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>player</title>',
    }),
  );
  await page.goto('/');
  type Policy = { featurePolicy: { allowsFeature: (f: string) => boolean } };
  const allows = () =>
    ['camera', 'microphone'].map((f) =>
      (document as unknown as Policy).featurePolicy.allowsFeature(f),
    );
  expect(await page.evaluate(allows)).toEqual([true, true]);
  await page.evaluate(
    (src) =>
      new Promise<void>((resolve) => {
        const f = document.createElement('iframe');
        // The frame asks for both: the page's Permissions-Policy still says no.
        f.allow = 'camera *; microphone *';
        f.src = src;
        f.onload = () => resolve();
        document.body.append(f);
      }),
    player,
  );
  const frame = page.frame({ url: player });
  expect(frame).not.toBeNull();
  expect(await frame?.evaluate(allows)).toEqual([false, false]);
});

test.describe('framed', () => {
  // The browser's refusal to frame the page is this test's point, not a page policy gap.
  test.use({ expectedRefusals: [/directive: "frame-ancestors 'none'"/] });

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
});
