import {
  type APIRequestContext,
  type APIResponse,
  expect,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { WEB_LIMITED_URL } from './servers';

// Rate limits in the website (Joel 2026-11-21): proxy.ts counts each visitor's page
// loads and server actions by address. A visitor over the limit gets exactly what a crash gives:
// a crash's status and headers and the site's error page (app/error.tsx). Runs against the
// one e2e server with limits on, whose clock stands still
// (E2E_NOW), so counts never slide away mid-test; each test and device has addresses of its own.

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
});

// The numbers as the rules state them (never read from the code's own table): 1,000 page loads
// and actions a minute (REQ-LIM-001), 2 sitemap requests a minute (REQ-LIM-024).
const PAGES_A_MINUTE = 1000;
const SITEMAP_A_MINUTE = 2;

/** A visitor address of this test's own (the server only reads the last forwarded entry). */
function address(project: string, n: number): string {
  const device = BEHAVIOUR_DEVICES.indexOf(project) + 1;
  return `203.0.${device * 10 + n}.1`;
}

/**
 * Uses up all but `left` of a visitor's page allowance, on a counted address that is quick to
 * answer (robots.txt; REQ-LIM-015 leaves out static files only), ten at a time.
 */
async function useAllowance(
  request: APIRequestContext,
  as: { headers: Record<string, string> },
  left: number,
): Promise<void> {
  let toSend = PAGES_A_MINUTE - left;
  const send = async () => {
    while (toSend-- > 0)
      expect(
        (await request.get(`${WEB_LIMITED_URL}/robots.txt`, as)).status(),
      ).toBe(200);
  };
  await Promise.all(Array.from({ length: 10 }, send));
}

/** A real crash: the page that fails to render, on a server with limits off (WEB_URL). */
const CRASH_URL = '/something-went-wrong';

/**
 * Whether `res` is what a crash gives: the crash's status, and Next's error document. The status
 * is whatever a real crash answers (500 before page caching; Cache Components streams the page,
 * so a crash now answers 200), so a limited answer can never differ from one.
 */
async function expectCrash(
  res: APIResponse,
  request: APIRequestContext,
): Promise<void> {
  const crash = await request.get(CRASH_URL);
  expect(res.status()).toBe(crash.status());
  expect(await res.text()).toContain('id="__next_error__"');
  expect(await crash.text()).toContain('id="__next_error__"');
}

/**
 * Headers a limited answer must share with a real crash. Next adds one more to a limited one,
 * `x-middleware-rewrite` (it marks every rewrite; the limiter rewrites to the crash page).
 */
const SAME_HEADERS = [
  'content-type',
  'cache-control',
  'vary',
  'link',
  'x-robots-tag',
];

test('a visitor over the page limit gets exactly what a crash gives (REQ-LIM-001, REQ-LIM-020, REQ-ERR-001, REQ-ERR-002)', async ({
  page,
  request,
}, info) => {
  const visitor = address(info.project.name, 1);
  const as = (ip: string) => ({ headers: { 'x-forwarded-for': ip } });
  await useAllowance(request, as(visitor), 1);
  const last = await request.get(`${WEB_LIMITED_URL}/about`, as(visitor));
  expect(last.status()).toBe(200);
  expect(await last.text()).not.toContain('id="__next_error__"');
  const limited = await request.get(`${WEB_LIMITED_URL}/about`, as(visitor));
  await expectCrash(limited, request);
  const crash = await request.get(CRASH_URL);
  for (const name of SAME_HEADERS) {
    expect(limited.headers()[name], name).toBe(crash.headers()[name]);
  }
  const extra = Object.keys(limited.headers()).filter(
    (name) => !(name in crash.headers()),
  );
  expect(extra).toEqual(['x-middleware-rewrite']);
  expect(await limited.text()).not.toMatch(/limit|too many|429/i);

  // A server action (a POST with Next's action header): a crash's status, and the action never
  // runs (an unknown action would otherwise be "not found", 404).
  const action = await request.post(`${WEB_LIMITED_URL}/about`, {
    headers: {
      'x-forwarded-for': visitor,
      'next-action': '00'.repeat(21),
      'content-type': 'text/plain;charset=UTF-8',
    },
    data: '[]',
  });
  expect(action.status()).toBe(500);
  expect(await action.text()).not.toMatch(/limit|too many|429/i);

  // In the browser: the site's error page, as a crash shows it, with its "Try again" button.
  for (const url of [CRASH_URL, `${WEB_LIMITED_URL}/about`]) {
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': visitor });
    await page.goto(url);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Something went wrong' }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText(
      'Please try again later.',
    );
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Go to the home page' }),
    ).toBeVisible();
  }

  // Another visitor is unaffected.
  const other = await request.get(
    `${WEB_LIMITED_URL}/about`,
    as(address(info.project.name, 2)),
  );
  expect(other.status()).toBe(200);
});

test('a visitor who goes over the limit while on a page sees the crash page on their next click (REQ-LIM-020, REQ-ERR-001)', async ({
  page,
  request,
}, info) => {
  const visitor = address(info.project.name, 5);
  const as = { headers: { 'x-forwarded-for': visitor } };
  await useAllowance(request, as, 1);
  // The last page load allowed; the page's own requests from here on (prefetches, the click's
  // navigation) are over the limit.
  await page.setExtraHTTPHeaders(as.headers);
  await page.goto(`${WEB_LIMITED_URL}/about`);
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'The heart behind He Is Real',
    }),
  ).toBeVisible();
  await page
    .getByRole('contentinfo')
    .getByRole('link', { name: 'Contact us' })
    .click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Something went wrong' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('the sitemap has its own small allowance (REQ-LIM-024)', async ({
  request,
}, info) => {
  const as = { headers: { 'x-forwarded-for': address(info.project.name, 3) } };
  for (let i = 0; i < SITEMAP_A_MINUTE; i++) {
    // Dev has no sitemap (indexing off): 404, still counted.
    expect(
      (await request.get(`${WEB_LIMITED_URL}/sitemap.xml`, as)).status(),
    ).toBe(404);
  }
  await expectCrash(
    await request.get(`${WEB_LIMITED_URL}/sitemap.xml`, as),
    request,
  );
  // Pages are counted separately.
  expect((await request.get(`${WEB_LIMITED_URL}/about`, as)).status()).toBe(
    200,
  );
});

test('a page path ending like a picture is still counted (REQ-LIM-015)', async ({
  request,
}, info) => {
  const as = { headers: { 'x-forwarded-for': address(info.project.name, 4) } };
  await useAllowance(request, as, 1);
  expect(
    (await request.get(`${WEB_LIMITED_URL}/no-such-page.png`, as)).status(),
  ).toBe(404);
  await expectCrash(
    await request.get(`${WEB_LIMITED_URL}/no-such-page.png`, as),
    request,
  );
});
