import { type INestApplication, Logger } from '@nestjs/common';
import { run, TestDatabase } from '@heisreal/database/integration-testing';
import { LOG_SINKS } from '@heisreal/logging/event';
import { startPublicRead } from './app';

/**
 * M0 task 0.9 end to end: one published story in SurrealDB 3.2.4, read by api-public-read's
 * real app on its own read-only login, as the contract says (api-public-read.yaml,
 * getStoryBySlug), and what it answers when the database is down.
 */
const SLUG = 'test-story-walking-skeleton';

describe('GET /v1/stories/{slug} on SurrealDB', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;
  let passTime: (ms: number) => void;

  beforeAll(async () => {
    t = await TestDatabase.create();
    // One obviously fake, published story, loaded by the migrator as system data (as the
    // walking skeleton's old seed did): its submitter agreed to the testimony consent, which
    // publishing needs, and has a made-up Clerk id, so nobody can sign in as them.
    await run(
      await t.migrator(),
      `CREATE user:dev_seed CONTENT {
         clerkUserId: 'fixture_dev_seed',
         termsOfUse: termsOfUseAgreement:0, termsOfUseAgreedAt: time::now(),
         testimonyConsent: testimonyConsent:0, testimonyConsentAgreedAt: time::now()
       };
       LET $s = (CREATE ONLY story:dev_seed CONTENT {
         submitter: user:dev_seed, slug: '${SLUG}',
         title: 'Test story: the walking skeleton',
         description: 'Placeholder content for the development site. This is not a real testimony.',
         body: 'This is test text, written to check that a published story travels from the database through api-public-read to the page. Nobody shared this story and nothing in it happened. Real stories arrive with the first submissions.',
         bylineName: 'Test Person', primaryFormat: 'written', themeRefs: [theme:common]
       });
       FOR $step IN [['sent', 'person'], ['approved', 'moderator']] {
         CREATE storyStatusLog CONTENT { story: $s.id, action: $step[0], actor: $step[1],
           by: IF $step[1] = 'moderator' { user:dev_seed_moderator } };
       };`,
    );
    // Through startPublicRead, so every response is checked against the contract.
    ({ app, url, passTime } = await startPublicRead(t));
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('serves the seeded test story', async () => {
    const res = await fetch(`${url}/v1/stories/${SLUG}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toMatch(/^"[A-Za-z0-9_-]{27}"$/);
    const story = (await res.json()) as Record<string, unknown>;
    expect(story).toMatchObject({
      id: 'dev_seed',
      slug: SLUG,
      title: 'Test story: the walking skeleton',
      bylineName: 'Test Person',
      primaryFormat: 'written',
      media: [],
      image: null,
      transcript: null,
      themes: [{ id: 'common', name: 'Common' }],
      version: 3, // created, then three status entries (submitted, picked up, approved)
    });
    expect(Date.parse(String(story['publishedAt']))).not.toBeNaN();
    // Nothing private or about moderation: no submitter, consent or status.
    expect(Object.keys(story).sort()).toEqual([
      'body',
      'bylineName',
      'description',
      'id',
      'image',
      'media',
      'primaryFormat',
      'publishedAt',
      'slug',
      'themes',
      'title',
      'transcript',
      'updatedAt',
      'version',
    ]);
  });

  it.each(['no-such-story', 'Not_A_Slug', 'a--b', 'a'.repeat(201)])(
    'answers a 404 problem for %p',
    async (slug) => {
      const res = await fetch(`${url}/v1/stories/${slug}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toMatch(
        /^application\/problem\+json/,
      );
      expect(await res.json()).toMatchObject({
        status: 404,
        code: 'story_not_found',
      });
    },
  );

  it('answers 503 service_restarting and a failing health check when the database is down, and logs both as restarting, the health check’s failure on its own request’s event (SB31)', async () => {
    const closed = await t.service('api_public_read');
    await closed.close();
    const events: Record<string, unknown>[] = [];
    const lines: Record<string, unknown>[] = [];
    const sinksBefore = [...LOG_SINKS];
    LOG_SINKS.splice(0, LOG_SINKS.length, {
      write: (_severity, entry) => {
        lines.push(entry);
        if (entry['event'] === 'request') events.push(entry);
      },
    });
    // Nest's own lines (off in this app): a warning written through them would be its own line.
    const warned = vi.spyOn(Logger.prototype, 'warn');
    const down = await startPublicRead(t, undefined, closed, {
      asMain: true,
    });
    try {
      const res = await fetch(`${down.url}/v1/stories/${SLUG}`);
      expect(res.status).toBe(503);
      // Nothing about the failure reaches the visitor beyond "restarting, try again then".
      expect(await res.json()).toEqual({
        type: 'about:blank',
        title: 'Service restarting',
        status: 503,
        code: 'service_restarting',
        detail:
          'Our compute is currently restarting. Please try again in a few minutes.',
        restartingSince: expect.any(String),
        retryAfterSeconds: 120,
      });
      const health = await fetch(`${down.url}/health`);
      expect(health.status).toBe(503);
      expect(await health.json()).toEqual({
        status: 'degraded',
        service: 'api-public-read',
        db: 'down',
      });
      // Both answers are the database being away, with its code, on the requests' events.
      // Each is written when its response closes, a moment after the answer arrives.
      await expect.poll(() => events.length).toBeGreaterThanOrEqual(2);
      for (const route of ['/v1/stories/:slug', '/health']) {
        expect(
          events.find((e) => (e['http'] as { route?: string }).route === route),
        ).toMatchObject({
          severity: 'WARNING',
          outcome: 'restarting',
          http: { status_code: 503 },
          error: {
            type: 'DatabaseUnavailable',
            code: 'service_restarting',
            retriable: true,
          },
        });
      }
      // The health check's own failure is on its request's event (its kind, never the
      // database's text, and the timed query), never a line of its own (SB31).
      const healthEvent = events.find(
        (e) => (e['http'] as { route?: string }).route === '/health',
      );
      expect(healthEvent).toMatchObject({
        error: { name: expect.any(String) },
        db: { calls: 1, slowest: { name: 'health' } },
      });
      expect(
        lines.filter((l) => /health check failed/i.test(String(l['message']))),
      ).toEqual([]);
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
      LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
      await down.app.close();
    }
  });

  it('serves a written story’s image by its shape, never its storage path (D53)', async () => {
    await run(
      await t.migrator(),
      `-- A2: only a processed image can be published (the migrator may record that itself).
       -- A new image on a public story hides it (D59) until a moderator shows it again.
       CREATE storyFile:⟨dev-seed/dev-seed.webp⟩ CONTENT { story: story:dev_seed,
         person: user:dev_seed, format: 'image', contentType: 'image/webp',
         sizeBytes: 1000, storyVersion: 1, width: 1200, height: 1600, processing: 'ready' };
       UPDATE story:dev_seed SET image = { file: storyFile:⟨dev-seed/dev-seed.webp⟩ };
       CREATE storyStatusLog CONTENT { story: story:dev_seed, action: 'shownByModerator',
         actor: 'moderator', by: user:dev_seed_moderator };`,
    );
    passTime(30_000); // the story page read earlier is 30 seconds old
    const story = (await (await fetch(`${url}/v1/stories/${SLUG}`)).json()) as {
      image: unknown;
    };
    expect(story.image).toEqual({
      url: null,
      width: 1200,
      height: 1600,
    });
    expect(JSON.stringify(story)).not.toContain('dev-seed.webp');
    expect(JSON.stringify(story)).not.toContain('processing');
  });
});
