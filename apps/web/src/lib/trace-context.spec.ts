/**
 * @jest-environment node
 */
import { trace } from '@opentelemetry/api';
import { resetTracing, startTracing } from '@heisreal/logging/tracing';
import { browseStories, getRelatedStories, listThemes } from './browse';
import { getLegalDocument } from './legal';
import { getPublicStory } from './public-stories';
import { siteVideoLink } from './site-videos';

/**
 * Every call web's server makes to api-public-read sends exactly three headers: `accept`, the
 * website key, and the page's own `traceparent` (LG-16 A, Joel 2026-11-30: the single named
 * exception to D32). This is the forwarding guard: any other header (a cookie, the visitor's
 * address or user agent, `tracestate`) added to any of these calls fails it.
 */
const ALLOWED = ['accept', 'traceparent', 'x-website-key'];

/** Every server reader that calls api-public-read, each once. */
const READERS: [string, () => Promise<unknown>][] = [
  ['browseStories (a page of cards)', () => browseStories({ q: 'healing' })],
  ['listThemes (kept for a while)', () => listThemes()],
  ['getRelatedStories', () => getRelatedStories('test-story')],
  ['getPublicStory', () => getPublicStory('test-story')],
  ['siteVideoLink', () => siteVideoLink('founder-intro')],
  ['getLegalDocument', () => getLegalDocument('terms-of-use')],
];

describe('what web’s server sends api-public-read (LG-16, D32)', () => {
  const saved = {
    url: process.env['API_PUBLIC_READ_URL'],
    key: process.env['WEBSITE_KEY'],
    fetch: global.fetch,
  };
  let sentHeaders: Record<string, string>[];

  beforeEach(() => {
    process.env['API_PUBLIC_READ_URL'] = 'https://api-public-read.example';
    process.env['WEBSITE_KEY'] = 'website-key-for-tests';
    sentHeaders = [];
    // The readers log a 404 as unavailable: not what this checks.
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      sentHeaders.push(init?.headers as Record<string, string>);
      return new Response(null, { status: 404 });
    }) as typeof fetch;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = saved.fetch;
    for (const [name, value] of [
      ['API_PUBLIC_READ_URL', saved.url],
      ['WEBSITE_KEY', saved.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** Calls `read`, whatever it answers to a 404, and returns the one call's headers. */
  async function headersOf(read: () => Promise<unknown>) {
    await read().catch(() => undefined);
    expect(sentHeaders).toHaveLength(1);
    return sentHeaders[0];
  }

  describe('with tracing on, inside a page’s span', () => {
    beforeAll(() => {
      // The website's own set-up (instrumentation.ts register), sending nowhere.
      expect(
        startTracing({
          service: 'web',
          exporter: {
            export: (_spans, done) => done({ code: 0 }),
            shutdown: async () => undefined,
          },
        }),
      ).toBe(true);
    });
    afterAll(() => resetTracing());

    it.each(READERS)(
      '%s sends only accept, the website key and the page’s traceparent (LG-16)',
      async (_, read) => {
        const tracer = trace.getTracer('test');
        const { headers, page } = await tracer.startActiveSpan(
          'page',
          async (span) => {
            const sent = await headersOf(read);
            span.end();
            return { headers: sent, page: span.spanContext() };
          },
        );
        expect(Object.keys(headers).sort()).toEqual(ALLOWED);
        expect(headers['x-website-key']).toBe('website-key-for-tests');
        expect(headers['traceparent']).toBe(
          `00-${page.traceId}-${page.spanId}-01`,
        );
      },
    );
  });

  describe('with tracing off', () => {
    it.each(READERS)(
      '%s still sends only those three, with a new UUID v7 trace (LG-16)',
      async (_, read) => {
        const headers = await headersOf(read);
        expect(Object.keys(headers).sort()).toEqual(ALLOWED);
        expect(headers['traceparent']).toMatch(
          /^00-[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}-[0-9a-f]{16}-01$/,
        );
      },
    );
  });
});
