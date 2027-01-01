import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import {
  createPeople,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import {
  API_OPTIONS,
  RATE_LIMIT_CLOCK,
  RATE_LIMITS_ACTIVE,
} from '@heisreal/http';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { AppModule } from '../src/app/app.module';
import { JSON_BODY_LIMIT } from '../src/app/body-parser';
import { configure } from '../src/app/configure';

const MINUTE = 60_000;
// REQ-LIM-006's number, as the rule states it (never read from the code's own table).
const LIMIT = 10;

/** Our generic server error, the only thing a limited caller sees. */
const GENERIC = {
  type: 'about:blank',
  title: 'Internal server error',
  status: 500,
};

/**
 * Rate limits on api-admin (Joel 2026-11-21: "dont rate limit moderators or admins
 * themselves when authed but do rate limit unauthenticated requests strictly") through its real
 * AppModule and a real SurrealDB, on the test's clock (nothing waits on real time). Only
 * requests refused for sign-in count, per address; signed-in staff are never counted. The app is
 * set up as main.ts sets it up, and its wide events are kept here instead of stdout.
 */
describe('api-admin rate limits', () => {
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: INestApplication;
  let url: string;
  let clock = Date.UTC(2026, 10, 21, 12);
  const entries: Record<string, unknown>[] = [];
  const sink: LogSink = { write: (_severity, entry) => entries.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  beforeAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    await createPeople(t, {
      admin: 'user_admin',
      moderator: 'user_mod',
      member: 'user_member',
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
      .useValue(() => clock)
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

  const as = (sub: string, role: string) =>
    `Bearer ${clerk.token(sub, { role })}`;

  const send = (
    ip: string,
    {
      method = 'GET',
      path = '/v1/admin/block-list',
      auth,
    }: { method?: string; path?: string; auth?: string } = {},
  ) =>
    fetch(`${url}${path}`, {
      method,
      headers: {
        'x-forwarded-for': ip,
        ...(auth ? { authorization: auth } : {}),
      },
    });

  async function expectGeneric(res: Response) {
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toMatch(
      /^application\/problem\+json/,
    );
    expect(res.headers.get('retry-after')).toBeNull();
    expect(await res.json()).toEqual(GENERIC);
  }

  it('gives an address the generic error after 10 requests refused for sign-in, until the window slides on (REQ-LIM-006, REQ-LIM-007, REQ-LIM-019)', async () => {
    const ip = '203.0.113.40';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    await expectGeneric(await send(ip));
    // Before sign-in is checked: an Admin at the same address is turned away too (the accepted
    // side effect of a shared address), and another address isn't affected.
    await expectGeneric(await send(ip, { auth: as('user_admin', 'Admin') }));
    expect((await send('203.0.113.41')).status).toBe(401);

    clock += 2 * MINUTE;
    expect((await send(ip)).status).toBe(401);
  });

  it('counts a refused read of the AI check’s switch like any other refusal (REQ-LIM-006)', async () => {
    const ip = '203.0.113.47';
    const path = '/v1/admin/ai-check';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip, { path })).status).toBe(401);
    }
    await expectGeneric(await send(ip, { path }));
  });

  it('cuts off a burst sent all at once at the limit', async () => {
    const ip = '203.0.113.45';
    const burst = await Promise.all(
      Array.from({ length: 2 * LIMIT }, () => send(ip)),
    );
    const statuses = burst.map((r) => r.status).sort();
    expect(statuses).toEqual([
      ...Array(LIMIT).fill(401),
      ...Array(LIMIT).fill(500),
    ]);
  });

  it('counts a signed-in person who isn’t staff, and someone the database doesn’t know (REQ-LIM-006)', async () => {
    const ip = '203.0.113.50';
    const member = as('user_member', 'User');
    const stranger = as('user_unknown', 'Moderator');
    for (let i = 0; i < LIMIT; i++) {
      const res = await send(ip, { auth: i % 2 ? member : stranger });
      expect(res.status).toBe(403);
    }
    await expectGeneric(await send(ip, { auth: member }));
  });

  it('never limits signed-in staff, however many requests, at once or in a row (REQ-LIM-005, REQ-LIM-008)', async () => {
    const ip = '203.0.113.60';
    const admin = as('user_admin', 'Admin');
    const moderator = as('user_mod', 'Moderator');
    // Far more than any old staff limit (120 reads a minute), all inside one minute.
    for (let i = 0; i < 150; i++) {
      expect((await send(ip, { auth: admin })).status).toBe(200);
    }
    // A moderator's 403 on an Admin-only page is a normal answer, not a refusal: never counted.
    for (let i = 0; i < 3 * LIMIT; i++) {
      expect((await send(ip, { auth: moderator })).status).toBe(403);
    }
    // Nor is a refused change to the staff list, which they may read.
    const member = '/v1/admin/staff/someone%40heisreal.today';
    for (const method of ['PUT', 'DELETE']) {
      for (let i = 0; i < 2 * LIMIT; i++) {
        const res = await send(ip, { method, path: member, auth: moderator });
        expect(res.status).toBe(403);
      }
    }
    // Many at once: nothing counts while it runs.
    const parallel = await Promise.all(
      Array.from({ length: 4 * LIMIT }, () =>
        send(ip, { path: '/v1/moderation/stories', auth: moderator }),
      ),
    );
    expect(parallel.map((r) => r.status)).toEqual(Array(4 * LIMIT).fill(200));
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
    // Signed-in staff: never counted, so the marker never goes over.
    const res = await send(marker, { auth: as('user_admin', 'Admin') });
    await res.arrayBuffer();
    await vi.waitFor(() => {
      const found = entries.some(
        (e) => (e['client'] as { ip?: string } | undefined)?.ip === marker,
      );
      if (!found) throw new Error('not yet');
    });
  }

  /** A block-list change (no sign-in) with this JSON body. */
  const putWithBody = (ip: string, body: string) =>
    fetch(`${url}/v1/admin/block-list/emails/someone%40example.com`, {
      method: 'PUT',
      headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' },
      body,
    });

  it("logs only an address's first refusal in each minute, naming the group and never the address (REQ-LIM-021, REQ-LIM-007)", async () => {
    freshMinute();
    const before = limitedLines().length;
    const ip = '203.0.113.70';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    for (let i = 0; i < 5; i++) await expectGeneric(await send(ip));
    await settled();
    const lines = limitedLines().slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['rate_limit']).toEqual({
      group: 'staffRefused',
      decision: 'refused',
    });
    expect(JSON.stringify(lines[0])).not.toContain(ip);

    // A minute on, the address is still over (the last minute's refusals for sign-in still
    // count): its first refusal in this minute is logged, the rest are not.
    clock += MINUTE;
    for (let i = 0; i < 3; i++) await expectGeneric(await send(ip));
    await settled();
    expect(limitedLines().slice(before)).toHaveLength(2);
    expect(JSON.stringify(limitedLines().slice(before))).not.toContain(ip);
  });

  it('refuses an address over its limit before reading the body: broken and oversized bodies get only the generic error and write no line (REQ-LIM-007, REQ-LIM-021, REQ-LIM-019)', async () => {
    freshMinute();
    const tooLarge = 'x'.repeat(JSON_BODY_LIMIT + 1);
    // Under the limit the body is still read: broken JSON is a 400, one over the limit a 413.
    expect((await putWithBody('203.0.113.71', '{')).status).toBe(400);
    expect((await putWithBody('203.0.113.71', tooLarge)).status).toBe(413);

    const ip = '203.0.113.72';
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    // The first refusal is the one line this minute.
    await expectGeneric(await send(ip));
    await settled();
    const before = entries.length;
    for (const body of ['{', tooLarge]) {
      for (let i = 0; i < 3; i++) {
        await expectGeneric(await putWithBody(ip, body));
      }
    }
    await settled();
    // Only the marker request's own line since.
    const since = entries.slice(before);
    expect(since).toHaveLength(1);
    expect(JSON.stringify(since)).not.toContain(ip);
  });

  it('does not count a request whose body is refused before sign-in is checked (REQ-LIM-006)', async () => {
    freshMinute();
    const ip = '203.0.113.73';
    const tooLarge = 'x'.repeat(JSON_BODY_LIMIT + 1);
    // Well past the limit, one after another and all at once: each body is refused (400, 413),
    // never sign-in, so none of them counts.
    for (let i = 0; i < 2 * LIMIT; i++) {
      expect((await putWithBody(ip, '{')).status).toBe(400);
    }
    const burst = await Promise.all(
      Array.from({ length: LIMIT }, () => putWithBody(ip, tooLarge)),
    );
    expect(burst.map((r) => r.status)).toEqual(Array(LIMIT).fill(413));
    // A signed-in Admin at that address is served.
    expect((await send(ip, { auth: as('user_admin', 'Admin') })).status).toBe(
      200,
    );
    // Refusals for sign-in still count, up to the limit.
    for (let i = 0; i < LIMIT; i++) {
      expect((await send(ip)).status).toBe(401);
    }
    await expectGeneric(await send(ip));
  });
});
