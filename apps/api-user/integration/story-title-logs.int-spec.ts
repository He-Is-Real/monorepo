import { API_OPTIONS } from '@heisreal/http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import {
  agreeAll,
  createPeople,
  run,
  STORY_TEXT_PADDING,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { AppModule } from '../src/app/app.module';
import { apiUserWideEvents } from '../src/app/wide-events';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Entry = Record<string, any>;

/**
 * LGG-3 (Joel, 2026-12-02): a request about one of the person's own stories logs the story's
 * title in plain beside its id whenever api-user already has the title in hand: saving a draft,
 * editing it, sending it, taking it back to edit, reading it and deleting it. Never hashed: on a
 * successful save the request content stays a fingerprint and a length, and the title sits
 * beside it in plain. The story text and description are never on a successful save's event.
 */
describe('api-user logs a story’s title in plain (LGG-3)', () => {
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: INestApplication;
  let url: string;
  let keySeq = 0;
  const entries: Entry[] = [];
  const sink: LogSink = { write: (_severity, entry) => entries.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  const TITLE = 'How I found hope';
  const RENAMED = 'Hope, found again';
  const DESCRIPTION = 'Hope after a hard year';
  const TEXT = `My story${STORY_TEXT_PADDING}`;
  const key = () => `title-key-${++keySeq}-${'x'.repeat(16)}`;

  async function call(
    method: string,
    path: string,
    {
      body,
      headers = {},
      contentType = 'application/json',
    }: {
      body?: unknown;
      headers?: Record<string, string>;
      contentType?: string;
    } = {},
  ) {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${clerk.token('user_tia')}`,
        ...(body !== undefined ? { 'content-type': contentType } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (text ? JSON.parse(text) : undefined) as any,
    };
  }

  /** The request event for `method route`, once written (after the answer has gone). */
  async function eventFor(method: string, route: string, nth = 0) {
    const find = () =>
      entries.filter(
        (e) =>
          e['event'] === 'request' &&
          e['http']?.method === method &&
          e['http']?.route === route,
      )[nth];
    await vi.waitFor(() => expect(find()).toBeDefined());
    return find() ?? {};
  }

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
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
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    app.use(apiUserWideEvents()); // as main.ts
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    await run(
      await t.service('api_admin'),
      `CREATE theme:healing SET name = 'Healing', category = themeCategory:other;
       CREATE theme:doubt SET name = 'Doubt', category = themeCategory:other;`,
    );
    await createPeople(t, { tia: 'user_tia' });
    await agreeAll(await t.person('user_tia'));
  });
  afterAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    await app?.close();
    await t?.close();
  });

  it('saving, editing, sending, reading, taking back and deleting a story log its title in plain', async () => {
    const created = await call('POST', '/v1/stories', {
      body: {
        title: TITLE,
        description: DESCRIPTION,
        primaryFormat: 'written',
        body: TEXT,
        themeIds: ['healing', 'doubt'],
      },
      headers: { 'idempotency-key': key() },
    });
    expect(created.status).toBe(201);
    const { id } = created.body;

    // A successful save: the request content is a fingerprint and a length, never the words;
    // the title is beside it in plain, and nowhere hashed.
    const save = await eventFor('POST', '/v1/stories');
    expect(save['outcome']).toBe('ok');
    expect(save['story']).toEqual({ id, title: TITLE });
    expect(save['request']).toEqual({
      body_hash: expect.stringMatching(/^hk1:/),
      body_length: expect.any(Number),
    });
    const saved = JSON.stringify(save);
    expect(saved).not.toContain(TEXT);
    expect(saved).not.toContain(DESCRIPTION);
    expect(saved).not.toMatch(/title_hash/);

    // An autosave without the title logs the one the story already has; with it, the new one.
    const kept = await call('PATCH', `/v1/stories/${id}`, {
      body: { description: 'A hard year' },
      contentType: 'application/merge-patch+json',
      headers: { 'if-match': '"1"' },
    });
    expect(kept.status).toBe(200);
    expect((await eventFor('PATCH', '/v1/stories/:id', 0))['story']).toEqual({
      id,
      title: TITLE,
    });
    const renamed = await call('PATCH', `/v1/stories/${id}`, {
      body: { title: RENAMED },
      contentType: 'application/merge-patch+json',
      headers: { 'if-match': '"2"' },
    });
    expect(renamed.status).toBe(200);
    expect((await eventFor('PATCH', '/v1/stories/:id', 1))['story']).toEqual({
      id,
      title: RENAMED,
    });

    const read = await call('GET', `/v1/account/stories/${id}`);
    expect(read.status).toBe(200);
    const sent = await call('POST', `/v1/stories/${id}/submit`, {
      headers: {
        'if-match': `"${read.body.version}"`,
        'idempotency-key': key(),
      },
    });
    expect(sent.status).toBe(200);
    const editing = await call('POST', `/v1/stories/${id}/edit`, {
      headers: { 'if-match': `"${sent.body.version}"` },
    });
    expect(editing.status).toBe(200);
    const deleted = await call('DELETE', `/v1/stories/${id}`, {
      headers: { 'if-match': `"${editing.body.version}"` },
    });
    expect(deleted.status).toBe(204);

    for (const [method, route] of [
      ['GET', '/v1/account/stories/:id'],
      ['POST', '/v1/stories/:id/submit'],
      ['POST', '/v1/stories/:id/edit'],
      ['DELETE', '/v1/stories/:id'],
    ] as const) {
      const event = await eventFor(method, route);
      expect([route, event['outcome'], event['story']]).toEqual([
        route,
        'ok',
        expect.objectContaining({ id, title: RENAMED }),
      ]);
      expect(JSON.stringify(event)).not.toMatch(/title_hash/);
    }
  });
});
