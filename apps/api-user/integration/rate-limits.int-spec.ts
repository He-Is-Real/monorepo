import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import { TestDatabase } from '@heisreal/database/integration-testing';
import {
  API_OPTIONS,
  RATE_LIMIT_CLOCK,
  RATE_LIMITS_ACTIVE,
} from '@heisreal/http';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { AppModule } from '../src/app/app.module';
import { configure } from '../src/app/configure';
import {
  CLERK_BACKEND,
  type ClerkBackend,
} from '../src/app/erasure/clerk-backend';
import {
  BUNNY_WEBHOOK_CONFIG,
  MEDIA_JOBS,
} from '../src/app/media/bunny-webhook';

const MINUTE = 60_000;
// REQ-LIM-003's 10 deletes a minute, as the rule states it (never read from the code's own table).
const LIMIT = 10;
// REQ-LIM-018's 600 notices a minute, likewise.
const NOTICES = 600;

/** Clerk's webhook key (Svix) and Bunny's read-only library key, as the senders sign with them. */
const CLERK_KEY = Buffer.alloc(24, 7);
const BUNNY_KEY = 'a1b2c3d4-read-only-library-key';
const LIBRARY = 789855;

/** Clerk's Backend API: only the webhook key is used here. */
const clerkBackend: ClerkBackend = {
  webhookKey: async () => CLERK_KEY,
  passIssuer: () => null,
  deleteUser: async () => {
    throw new Error('not in these tests');
  },
  getUser: async () => {
    throw new Error('not in these tests');
  },
};

/** Our generic server error, the only thing a limited caller sees. */
const GENERIC = {
  type: 'about:blank',
  title: 'Internal server error',
  status: 500,
};

/**
 * Rate limits on api-user (Joel 2026-11-21) through its real AppModule, per address,
 * on the test's clock (nothing waits on real time). Requests count before sign-in is checked, so
 * these send no token: each answers 401 until the caller is over the limit. The app is set up
 * as main.ts sets it up, and its wide events are kept here instead of stdout.
 */
describe('api-user rate limits', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;
  let clock = Date.UTC(2026, 10, 21, 12);
  const entries: Record<string, unknown>[] = [];
  const sink: LogSink = { write: (_severity, entry) => entries.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  beforeAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    t = await TestDatabase.create();
    const clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_user'))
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
      .useValue(() => clock)
      .overrideProvider(CLERK_BACKEND)
      .useValue(clerkBackend)
      .overrideProvider(BUNNY_WEBHOOK_CONFIG)
      .useValue({ libraryId: LIBRARY, readonlyKey: async () => BUNNY_KEY })
      .overrideProvider(MEDIA_JOBS)
      .useValue({ publish: async () => undefined })
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
  });

  const send = (
    ip: string,
    method = 'DELETE',
    path = '/v1/stories/some-story',
  ) =>
    fetch(`${url}${path}`, {
      method,
      headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : '{}',
    });

  it('gives a caller over the limit only the generic error, until the window slides on (REQ-LIM-016, REQ-LIM-019)', async () => {
    const ip = '203.0.113.40';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    const limited = await send(ip);
    expect(limited.status).toBe(500);
    expect(limited.headers.get('content-type')).toMatch(
      /^application\/problem\+json/,
    );
    expect(limited.headers.get('retry-after')).toBeNull();
    expect(await limited.json()).toEqual(GENERIC);

    // Another address isn't affected, and deleting (a story or the account) has its own count: reads still answer.
    expect((await send('203.0.113.41')).status).toBe(401);
    expect((await send(ip, 'GET', '/v1/account')).status).toBe(401);

    clock += 3 * MINUTE;
    expect((await send(ip)).status).toBe(401);
  });

  /** The start of a clock minute at least two after the last: no earlier count is left. */
  const freshMinute = () => {
    clock += 3 * MINUTE;
    clock -= clock % MINUTE;
  };

  const limitedLines = () =>
    entries.filter(
      (e) => e['event'] === 'request' && e['outcome'] === 'rate_limited',
    );

  /** Waits for a request from another address to be logged: everything sent before it is. */
  async function settled() {
    const marker = '198.51.100.99';
    await (await send(marker, 'GET', '/v1/account')).arrayBuffer();
    await vi.waitFor(() => {
      const found = entries.some(
        (e) => (e['client'] as { ip?: string } | undefined)?.ip === marker,
      );
      if (!found) throw new Error('not yet');
    });
  }

  /** A delete (no sign-in) with this JSON body. */
  const deleteWithBody = (ip: string, body: string) =>
    fetch(`${url}/v1/stories/some-story`, {
      method: 'DELETE',
      headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' },
      body,
    });

  it("logs only an address's first refusal in each minute, naming the group and never the address (REQ-LIM-021)", async () => {
    freshMinute();
    const before = limitedLines().length;
    const ip = '203.0.113.42';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    for (let i = 0; i < 5; i++) expect((await send(ip)).status).toBe(500);
    await settled();
    const lines = limitedLines().slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['rate_limit']).toEqual({
      group: 'deletion',
      decision: 'refused',
    });
    expect(JSON.stringify(lines[0])).not.toContain(ip);

    // A minute on, the address is still over (its earlier tries still count): its first refusal
    // in this minute is logged, the rest are not.
    clock += MINUTE;
    for (let i = 0; i < 3; i++) expect((await send(ip)).status).toBe(500);
    await settled();
    expect(limitedLines().slice(before)).toHaveLength(2);
    expect(JSON.stringify(limitedLines().slice(before))).not.toContain(ip);
  });

  it('refuses an address over its limit before reading the body: broken and oversized bodies get only the generic error and write no line (REQ-LIM-021, REQ-LIM-019)', async () => {
    freshMinute();
    // Under the limit the body is still read: broken JSON is a 400, one over 100 KB a 413.
    expect((await deleteWithBody('203.0.113.43', '{')).status).toBe(400);
    expect(
      (await deleteWithBody('203.0.113.43', 'x'.repeat(200_000))).status,
    ).toBe(413);

    const ip = '203.0.113.44';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    // The first refusal is the one line this minute.
    expect((await send(ip)).status).toBe(500);
    await settled();
    const before = entries.length;
    for (const body of ['{', 'x'.repeat(2_000_000)]) {
      for (let i = 0; i < 3; i++) {
        const res = await deleteWithBody(ip, body);
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual(GENERIC);
      }
    }
    await settled();
    // Only the marker request's own line since.
    const since = entries.slice(before);
    expect(since).toHaveLength(1);
    expect(JSON.stringify(since)).not.toContain(ip);
  });

  /** A `user.updated` notice from Clerk, signed as Svix signs it (acknowledged, 204). */
  const clerkNotice = (ip: string) => {
    const id = `msg_${randomUUID()}`;
    const body = JSON.stringify({
      type: 'user.updated',
      data: { id: 'user_someone' },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', CLERK_KEY)
      .update(`${id}.${timestamp}.${body}`)
      .digest('base64');
    return fetch(`${url}/v1/webhooks/clerk`, {
      method: 'POST',
      headers: {
        'x-forwarded-for': ip,
        'content-type': 'application/json',
        'svix-id': id,
        'svix-timestamp': timestamp,
        'svix-signature': `v1,${signature}`,
      },
      body,
    });
  };

  /**
   * Bunny's "finished" notice for a video no story file names (acknowledged, 200), signed over
   * bytes spaced as no JSON serialiser would write them.
   */
  const bunnyNotice = (ip: string) => {
    const body = `{ "VideoLibraryId": ${LIBRARY},  "VideoGuid": "${randomUUID()}", "Status": 3 }`;
    return fetch(`${url}/v1/webhooks/bunny`, {
      method: 'POST',
      headers: {
        'x-forwarded-for': ip,
        'content-type': 'application/json',
        'x-bunnystream-signature': createHmac('sha256', BUNNY_KEY)
          .update(body)
          .digest('hex'),
        'x-bunnystream-signature-version': 'v1',
        'x-bunnystream-signature-algorithm': 'hmac-sha256',
      },
      body,
    });
  };

  it("accepts the sign-in service's and the video host's signed notices up to 600 a minute per address, counted together (REQ-LIM-018)", async () => {
    freshMinute();
    const ip = '203.0.113.50';
    // Half from each sender, all in one minute on the test's clock, each checked and acknowledged.
    for (let i = 0; i < NOTICES / 2; i++) {
      const clerk = await clerkNotice(ip);
      expect(clerk.status).toBe(204);
      const bunny = await bunnyNotice(ip);
      expect(bunny.status).toBe(200);
      await bunny.arrayBuffer();
    }
    // The next from either sender is over, whatever its signature.
    expect((await clerkNotice(ip)).status).toBe(500);
    expect((await bunnyNotice(ip)).status).toBe(500);
    // Another address isn't affected, and the address's own count is the notices' only: its
    // account requests still answer as usual.
    expect((await bunnyNotice('203.0.113.51')).status).toBe(200);
    expect((await send(ip, 'GET', '/v1/account')).status).toBe(401);
    // Once the window has slid on, the address's notices are accepted again.
    clock += 3 * MINUTE;
    expect((await clerkNotice(ip)).status).toBe(204);
  });

  it('gives a notice over the limit only the generic error and logs one line naming the group, never the address (REQ-LIM-018, REQ-LIM-019, REQ-LIM-021)', async () => {
    freshMinute();
    const before = limitedLines().length;
    const ip = '203.0.113.52';
    for (let i = 0; i < NOTICES; i++) {
      const res = await bunnyNotice(ip);
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    for (const notice of [bunnyNotice, clerkNotice, bunnyNotice]) {
      const limited = await notice(ip);
      expect(limited.status).toBe(500);
      expect(limited.headers.get('content-type')).toMatch(
        /^application\/problem\+json/,
      );
      expect(limited.headers.get('retry-after')).toBeNull();
      expect(await limited.json()).toEqual(GENERIC);
    }
    await settled();
    const lines = limitedLines().slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['rate_limit']).toEqual({
      group: 'webhooks',
      decision: 'refused',
    });
    expect(JSON.stringify(lines[0])).not.toContain(ip);
  });
});
