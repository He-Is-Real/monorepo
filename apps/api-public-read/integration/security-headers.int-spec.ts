import type { INestApplication } from '@nestjs/common';
import { TestDatabase } from '@heisreal/database/integration-testing';
import { startPublicRead } from './app';

// REQ-LIM-002's 120 reads a minute per address, as the rule states it.
const PER_ADDRESS = 120;

/** HDR-1 and HDR-2's set for an API answer (libs/http security-headers.ts). */
function expectSecurityHeaders(res: Response) {
  const h = res.headers;
  expect(h.get('content-security-policy')).toBe(
    "default-src 'none';frame-ancestors 'none'",
  );
  expect(h.get('x-frame-options')).toBe('DENY');
  expect(h.get('x-content-type-options')).toBe('nosniff');
  expect(h.get('cross-origin-resource-policy')).toBe('same-origin');
  expect(h.get('x-xss-protection')).toBe('0');
  expect(h.get('x-powered-by')).toBeNull();
  expect(h.get('strict-transport-security')).toBeNull();
  expect(h.get('referrer-policy')).toBeNull();
}

/**
 * api-public-read's security headers through its real AppModule, set up as main.ts does: on a
 * found answer, an unknown route, a rate-limited answer (the generic 500) and /health. No other
 * site may frame any answer.
 */
describe('api-public-read security headers', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    t = await TestDatabase.create();
    const now = Date.UTC(2026, 11, 1, 12);
    ({ app, url } = await startPublicRead(t, undefined, undefined, {
      rateLimits: { now: () => now },
      securityHeaders: true,
    }));
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  const get = (path: string, ip = '203.0.113.60') =>
    fetch(`${url}${path}`, { headers: { 'x-forwarded-for': ip } });

  it('sends the security headers on every answer, errors and /health included, and no site may frame one (REQ-LOOK-049)', async () => {
    const health = await get('/health');
    expect(health.status).toBe(200);
    expectSecurityHeaders(health);

    const themes = await get('/v1/themes');
    expect(themes.status).toBe(200);
    expectSecurityHeaders(themes);

    const unknown = await get('/v1/stories/no-such-story');
    expect(unknown.status).toBe(404);
    expectSecurityHeaders(unknown);

    const ip = '203.0.113.61';
    for (let i = 0; i < PER_ADDRESS; i++) {
      await (await get('/v1/themes', ip)).arrayBuffer();
    }
    const limited = await get('/v1/themes', ip);
    expect(limited.status).toBe(500);
    expectSecurityHeaders(limited);
  });
});
