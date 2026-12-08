import { API_OPTIONS } from '@heisreal/http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  connectDatabase,
  DatabaseRefusedError,
  stopConnecting,
} from '@heisreal/database';
import {
  type DatabaseRelay,
  databaseRelay,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import {
  SECRET_MANAGER_CLIENT,
  SECRETS_PROJECT,
  SecretsService,
} from '@heisreal/secrets';
import { LOG_SINKS } from '@heisreal/logging/event';
import { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { startPublicRead } from './app';

/**
 * SurrealDB on Spot (Joel, 2026-11-07): when Google takes the database's machine back, every API
 * answers `503 service_restarting` with when to try again, at once rather than hanging, and
 * answers normally as soon as the database is back. api-public-read serves the copy it kept of
 * a public answer (up to 30 minutes old) instead, when it has one. A copy that starts while the
 * database is away starts anyway and answers the same until it has connected ("gap a"); one
 * whose sign-in the database refuses doesn't start at all (Joel, 2026-11-08).
 *
 * The database "stops" behind a TCP relay the test controls (`databaseRelay`).
 */
describe('a database restart', () => {
  let t: TestDatabase;
  let app: INestApplication | undefined;
  let db: Surreal | undefined;
  let database: DatabaseRelay | undefined;

  const saved = { ...process.env };
  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
    await app?.close();
    app = undefined;
    if (db) stopConnecting(db);
    await db?.close();
    db = undefined;
    await database?.close();
    await t?.close();
  });

  it('answers 503 service_restarting while the database is away, and recovers when it is back (REQ-ERR-026, REQ-ERR-031, REQ-ERR-037, REQ-BRW-057)', async () => {
    t = await TestDatabase.create();
    database = await databaseRelay(t.url);
    // The services' own connect, with their reconnect settings, through the relay.
    const password = t.servicePasswords.get('api_public_read');
    db = await connectDatabase(
      new Surreal(),
      {
        url: database.url,
        namespace: t.namespace,
        database: t.database,
        username: 'api_public_read',
        passwordSecret: 'unused',
      },
      { get: async () => password } as unknown as SecretsService,
    );
    const started = await startPublicRead(t, undefined, db);
    app = started.app;
    // A new path each time unless the answer cache is what's checked.
    const get = (path: string) => fetch(`${started.url}${path}`);
    const kept = await get('/v1/stories?limit=1');
    expect(kept.status).toBe(200);
    const keptBody: unknown = await kept.json();

    database.stop();
    await expect
      .poll(async () => (await get('/v1/stories?limit=2')).status)
      .toBe(503);

    const before = Date.now();
    const res = await get('/v1/stories?limit=3');
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toMatch(
      /^application\/problem\+json/,
    );
    const body = (await res.json()) as {
      code: string;
      restartingSince: string;
      retryAfterSeconds: number;
    };
    expect(body.code).toBe('service_restarting');
    // The default estimate is 2 minutes, counted from when this copy saw it go.
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(60);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(Date.parse(body.restartingSince)).toBeLessThanOrEqual(before);
    expect(res.headers.get('retry-after')).toBe(String(body.retryAfterSeconds));
    // The health probe still answers, and says the database is down.
    expect((await get('/health')).status).toBe(503);

    // Cache B (Joel, 2026-11-07): within its 30 seconds, an answer is served from memory as usual
    // (with shared caching on, browsers may keep it for what's left of them);
    process.env['PUBLIC_RESPONSE_CACHING'] = 'on';
    const fresh = await get('/v1/stories?limit=1');
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('cache-control')).toBe('public, max-age=30');
    // past it, the copy is served only because the database is away, and kept by nobody else;
    started.passTime(31_000);
    const fallback = await get('/v1/stories?limit=1');
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get('cache-control')).toBe('no-store');
    expect(await fallback.json()).toEqual(keptBody);
    // after 30 minutes there's no copy, so it's the restarting answer.
    started.passTime(30 * 60_000);
    expect((await get('/v1/stories?limit=1')).status).toBe(503);

    database.start();
    await expect
      .poll(async () => (await get('/v1/stories?limit=4')).status, {
        timeout: 20_000,
      })
      .toBe(200);
    expect((await get('/health')).status).toBe(200);
  });

  it('says on each request’s event how the memory cache answered it (LG-12, Joel 24 Nov 2026)', async () => {
    const events: Record<string, unknown>[] = [];
    const sinksBefore = [...LOG_SINKS];
    LOG_SINKS.splice(0, LOG_SINKS.length, {
      write: (_severity, entry) => {
        if (entry['event'] === 'request') events.push(entry);
      },
    });
    try {
      t = await TestDatabase.create();
      database = await databaseRelay(t.url);
      const password = t.servicePasswords.get('api_public_read');
      db = await connectDatabase(
        new Surreal(),
        {
          url: database.url,
          namespace: t.namespace,
          database: t.database,
          username: 'api_public_read',
          passwordSecret: 'unused',
        },
        { get: async () => password } as unknown as SecretsService,
      );
      const started = await startPublicRead(t, undefined, db, {
        asMain: true,
      });
      app = started.app;
      /** The request's status and its event's `cache` group (written once the response closes). */
      const cacheOf = async (headers: Record<string, string> = {}) => {
        const seen = events.length;
        const res = await fetch(`${started.url}/v1/stories?limit=1`, {
          headers,
        });
        await res.arrayBuffer();
        await expect.poll(() => events.length).toBe(seen + 1);
        return {
          status: res.status,
          etag: res.headers.get('etag') ?? '',
          cache: events[seen]?.['cache'],
        };
      };

      const miss = await cacheOf();
      expect(miss).toMatchObject({
        status: 200,
        cache: { hit: false, stale: false, not_modified: false },
      });
      expect(miss.cache).not.toHaveProperty('age_ms');

      started.passTime(4_000);
      expect(await cacheOf()).toMatchObject({
        status: 200,
        cache: { hit: true, stale: false, age_ms: 4_000, not_modified: false },
      });

      // The browser already holds it: a 304, still from memory.
      expect(await cacheOf({ 'If-None-Match': miss.etag })).toMatchObject({
        status: 304,
        cache: { hit: true, stale: false, age_ms: 4_000, not_modified: true },
      });

      // Past its 30 seconds with the database away: the kept copy, stale.
      database.stop();
      started.passTime(60_000);
      await expect
        .poll(async () => (await cacheOf()).cache)
        .toEqual({
          hit: true,
          stale: true,
          age_ms: 64_000,
          not_modified: false,
        });

      // The same stale copy to a browser that already holds it: Express answers 304 itself,
      // and the event says so. A browser revalidates with `max-age=0`; fetch would otherwise add
      // `no-cache` to a conditional request, which Express never answers with a 304.
      expect(
        await cacheOf({
          'If-None-Match': miss.etag,
          'Cache-Control': 'max-age=0',
        }),
      ).toMatchObject({
        status: 304,
        cache: { hit: true, stale: true, age_ms: 64_000, not_modified: true },
      });
    } finally {
      LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    }
  });

  /**
   * The service's own start-up: the real DatabaseModule (connecting as service:api_public_read
   * from the environment, as on Cloud Run), only Secret Manager swapped for the given password.
   */
  async function startService(
    url: string,
    password: string,
    { namespace = t.namespace }: { namespace?: string } = {},
  ) {
    Object.assign(process.env, {
      SURREAL_URL: url,
      SURREAL_NAMESPACE: namespace,
      SURREAL_DATABASE: t.database,
      SURREAL_USER: 'api_public_read',
      SURREAL_PASSWORD_SECRET: 'surreal-api-public-read-password',
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SecretsService)
      .useValue({ get: async () => password })
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    return (path: string) => fetch(`${base}${path}`);
  }

  it('starts while the database is away, answers 503 service_restarting, and serves once it has connected (REQ-ERR-026, REQ-ERR-031, REQ-ERR-037)', async () => {
    t = await TestDatabase.create();
    database = await databaseRelay(t.url, { up: false });
    const before = Date.now();
    const get = await startService(
      database.url,
      t.servicePasswords.get('api_public_read') ?? '',
    );
    // No answer isn't a reason to stop: it started, and answers.
    const res = await get('/v1/stories?limit=1');
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      code: string;
      restartingSince: string;
      retryAfterSeconds: number;
    };
    expect(body.code).toBe('service_restarting');
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(60);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(120);
    // Since this copy first failed to connect: after it started, not before.
    expect(Date.parse(body.restartingSince)).toBeGreaterThanOrEqual(
      before - 1000,
    );
    expect(res.headers.get('retry-after')).toBe(String(body.retryAfterSeconds));
    // The health probe answers (Cloud Run's own checks only need the port open).
    expect((await get('/health')).status).toBe(503);

    database.start();
    await expect
      .poll(async () => (await get('/v1/stories?limit=2')).status, {
        timeout: 20_000,
      })
      .toBe(200);
    expect((await get('/health')).status).toBe(200);
  });

  it("doesn't start when the database answers but refuses its sign-in (Joel, 2026-11-08)", async () => {
    t = await TestDatabase.create();
    // A wrong password: Cloud Run keeps the previous revision, because this one never opens its port.
    await expect(startService(t.url, 'not-the-password')).rejects.toThrow(
      DatabaseRefusedError,
    );
    // An unknown namespace is refused the same way.
    await expect(
      startService(t.url, t.servicePasswords.get('api_public_read') ?? '', {
        namespace: 'no_such_namespace',
      }),
    ).rejects.toThrow(DatabaseRefusedError);
    expect(app).toBeUndefined();
  });
});
