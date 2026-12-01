import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import { TestDatabase } from '@heisreal/database/integration-testing';
import {
  corsOptions,
  RATE_LIMIT_CLOCK,
  RATE_LIMITS_ACTIVE,
  useSecurityHeaders,
} from '@heisreal/http';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app/app.module';
import { useBodyParser } from '../src/app/body-parser';

const WEBSITE = 'https://web.example';
// REQ-LIM-009's 60 health checks a minute, as the rule states it.
const HEALTH_LIMIT = 60;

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
 * api-admin's security headers through its real AppModule, set up as main.ts does (CORS for the
 * website, then `useSecurityHeaders`, then its body parser): on a found answer, a refused sign-in, an unknown route, a
 * rate-limited answer (the generic 500) and /health. No other site may frame any answer.
 */
describe('api-admin security headers', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    t = await TestDatabase.create();
    const clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_admin'))
      .overrideProvider(CLERK_CONFIG)
      .useValue(
        parseClerkConfig({
          issuer: clerk.issuer,
          publicKeyPem: clerk.publicKeyPem,
          authorizedParties: clerk.authorizedParty,
        }),
      )
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .overrideProvider(RATE_LIMITS_ACTIVE)
      .useValue(true)
      .overrideProvider(RATE_LIMIT_CLOCK)
      .useValue(() => Date.UTC(2026, 11, 1, 12))
      .compile();
    app = moduleRef.createNestApplication({
      logger: false,
      cors: corsOptions(WEBSITE),
    });
    useSecurityHeaders(app);
    useBodyParser(app as NestExpressApplication);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  const get = (path: string, ip = '203.0.113.60') =>
    fetch(`${url}${path}`, {
      headers: { origin: WEBSITE, 'x-forwarded-for': ip },
    });

  it('sends the security headers on every answer, errors and /health included, and no site may frame one (REQ-LOOK-049)', async () => {
    const health = await get('/health');
    expect(health.status).toBe(200);
    expectSecurityHeaders(health);
    // The website's own call still gets its CORS allow line beside them.
    expect(health.headers.get('access-control-allow-origin')).toBe(WEBSITE);

    const refused = await get('/v1/admin/block-list');
    expect(refused.status).toBe(401);
    expectSecurityHeaders(refused);

    const unknown = await get('/v1/no-such-route');
    expect(unknown.status).toBe(404);
    expectSecurityHeaders(unknown);

    const ip = '203.0.113.61';
    for (let i = 0; i < HEALTH_LIMIT; i++) {
      await (await get('/health', ip)).arrayBuffer();
    }
    const limited = await get('/health', ip);
    expect(limited.status).toBe(500);
    expectSecurityHeaders(limited);
  });

  it('sends no X-Powered-By on the CORS pre-check', async () => {
    const res = await fetch(`${url}/v1/account`, {
      method: 'OPTIONS',
      headers: {
        origin: WEBSITE,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(WEBSITE);
    expect(res.headers.get('x-powered-by')).toBeNull();
  });
});
