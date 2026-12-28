/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { addLogSink, unlistedLogFields } from '@heisreal/logging';
import { proxy } from './proxy';

// Axiom's field budget (libs/logging fields.ts): every field the website's request event and
// search event carry must be on the list. The e2e suite sees the same events, but can't fail on a
// new field.
describe("the website's request event fields", () => {
  const env = process.env['SITE_ENVIRONMENT'];
  afterEach(() => {
    if (env === undefined) delete process.env['SITE_ENVIRONMENT'];
    else process.env['SITE_ENVIRONMENT'] = env;
    jest.restoreAllMocks();
  });

  it('writes only fields the list names: a timed page, a page kept until release, and a search', () => {
    // prod: `/stories` is kept 30 s (cache.policy and cache.ttl_seconds), `/faqs` until release.
    process.env['SITE_ENVIRONMENT'] = 'prod';
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const entries: Record<string, unknown>[] = [];
    const remove = addLogSink({ write: (_, e) => void entries.push(e) });
    try {
      for (const url of ['/stories?q=hope&tags=prayer', '/faqs']) {
        proxy(
          new NextRequest(`https://heisreal.example${url}`, {
            headers: {
              'x-forwarded-for': '192.0.2.1',
              'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0',
            },
          }),
        );
      }
    } finally {
      remove();
    }
    expect(entries.map((e) => e['event'])).toEqual([
      'request',
      'search',
      'request',
    ]);
    expect(entries[0]).toMatchObject({
      cache: { policy: 'timed', ttl_seconds: 30 },
    });
    expect(unlistedLogFields(entries)).toEqual([]);
  });

  it('marks a page event signed in from __client_uat, and writes no cookie value (LGG-1)', () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const entries: Record<string, unknown>[] = [];
    const remove = addLogSink({ write: (_, e) => void entries.push(e) });
    try {
      for (const cookie of [
        '__client_uat=1764672001; __session=session-token-value',
        '__client_uat=0; __session=session-token-value',
        undefined,
      ]) {
        proxy(
          new NextRequest('https://heisreal.example/faqs', {
            headers: cookie ? { cookie } : {},
          }),
        );
      }
    } finally {
      remove();
    }
    expect(entries.map((e) => e['user'])).toEqual([
      { signed_in: true },
      { signed_in: false },
      { signed_in: false },
    ]);
    const written = JSON.stringify(entries);
    expect(written).not.toContain('1764672001');
    expect(written).not.toContain('session-token-value');
    expect(written).not.toContain('__client_uat');
    expect(unlistedLogFields(entries)).toEqual([]);
  });
});

// A visitor over a limit writes one line a minute, naming the group, never the address. Limits on
// as Cloud Run turns them on (`K_SERVICE`); the clock (`Date.now`, which `serverNow` reads outside
// e2e) stands still and is moved by hand, so nothing waits on real time. The proxy's counts last
// for the whole file: each test has addresses of its own.
describe("the website's rate-limit log", () => {
  // The numbers as the rules state them: 1,000 page loads a minute (REQ-LIM-001), 2 sitemap
  // requests a minute (REQ-LIM-024).
  const PAGES_A_MINUTE = 1000;
  const SITEMAP_A_MINUTE = 2;
  const MINUTE = 60_000;
  const start = Date.parse('2026-12-08T12:00:00Z');
  const userAgent = 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0';
  let now = start;
  let entries: Record<string, unknown>[] = [];
  let remove: () => void = () => undefined;

  beforeEach(() => {
    process.env['K_SERVICE'] = 'web';
    now = start;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    entries = [];
    remove = addLogSink({ write: (_, e) => void entries.push(e) });
  });
  afterEach(() => {
    remove();
    delete process.env['K_SERVICE'];
    jest.restoreAllMocks();
  });

  const load = (path: string, ip: string, method = 'GET') =>
    proxy(
      new NextRequest(`https://heisreal.example${path}`, {
        method,
        headers: { 'x-forwarded-for': ip, 'user-agent': userAgent },
      }),
    );
  const isCrash = (res: Response) =>
    (res.headers.get('x-middleware-rewrite') ?? '').includes(
      '/something-went-wrong',
    );

  it("logs only an address's first refused page load in each minute, naming the group and never the address (REQ-LIM-021)", () => {
    const ip = '198.51.100.7';
    for (let i = 0; i < PAGES_A_MINUTE; i++) load('/about', ip);
    entries = [];

    // Five refusals, a server action among them: each still gets the crash page; one line.
    const answers = [
      load('/about', ip),
      load('/about', ip),
      load('/about', ip, 'POST'),
      load('/about', ip),
      load('/about', ip),
    ];
    expect(answers.every(isCrash)).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'request',
      outcome: 'rate_limited',
      rate_limit: { group: 'webPages', decision: 'refused' },
      // What the visitor was attempting, and with what.
      http: { method: 'GET', path: '/about' },
      client: { user_agent: userAgent },
    });
    expect(entries[0]['client']).not.toHaveProperty('ip');
    expect(JSON.stringify(entries)).not.toContain(ip);
    expect(unlistedLogFields(entries)).toEqual([]);

    // Half a minute on, still over: nothing more.
    now = start + MINUTE / 2;
    expect(isCrash(load('/stories', ip))).toBe(true);
    expect(entries).toHaveLength(1);

    // A minute after the first line, still over: one new line, then nothing.
    now = start + MINUTE;
    const later = [load('/faqs', ip), load('/faqs', ip), load('/faqs', ip)];
    expect(later.every(isCrash)).toBe(true);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      outcome: 'rate_limited',
      rate_limit: { group: 'webPages', decision: 'refused' },
      http: { method: 'GET', path: '/faqs' },
    });
    expect(JSON.stringify(entries)).not.toContain(ip);

    // Another address is unaffected, and its page loads are logged as ever.
    expect(isCrash(load('/about', '198.51.100.8'))).toBe(false);
    expect(entries).toHaveLength(3);
    expect(entries[2]).toMatchObject({
      outcome: 'ok',
      client: { ip: '198.51.100.8' },
    });
  });

  it("logs only an address's first refused sitemap request in each minute, apart from its pages (REQ-LIM-021)", () => {
    const ip = '198.51.100.9';
    for (let i = 0; i < SITEMAP_A_MINUTE; i++) load('/sitemap.xml', ip);
    entries = [];
    for (let i = 0; i < 4; i++)
      expect(isCrash(load('/sitemap.xml', ip))).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      outcome: 'rate_limited',
      rate_limit: { group: 'webSitemap', decision: 'refused' },
      http: { method: 'GET', path: '/sitemap.xml' },
    });
    expect(JSON.stringify(entries)).not.toContain(ip);

    // Its page loads are counted apart, and logged as ever.
    expect(isCrash(load('/about', ip))).toBe(false);
    expect(entries.at(-1)).toMatchObject({
      outcome: 'ok',
      rate_limit: { group: 'webPages', decision: 'allowed' },
    });
  });
});
