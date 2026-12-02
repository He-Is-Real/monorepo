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
