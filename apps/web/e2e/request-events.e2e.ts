import { type ChildProcess, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_NOW, STUB_PORT, WEB_EVENTS_PORT } from './servers';

// The website's request event carries the page's route pattern, the status sent and the whole
// time, like the APIs' events, and a search's own event the number of stories found
// (writing-logs skill), so the dashboards count the website in failure share and p95 and show
// searches that found nothing. The proxy starts both and they are written once the page is sent
// (src/lib/request-end.ts). The built server runs here with its stdout read, as on Cloud Run,
// with the stories page kept as a saved copy (E2E_PAGE_CACHE), as in production.
// Not about the screen: one device, chosen before the server starts.

const DEVICE = 'desktop-1280';

// One server on one port for every test here: they run in one worker, in order.
test.describe.configure({ mode: 'serial' });

type Entry = Record<string, unknown> & {
  http?: Record<string, unknown>;
  search?: Record<string, unknown>;
};

const url = `http://127.0.0.1:${WEB_EVENTS_PORT}`;
let server: ChildProcess | undefined;
let output = '';

// eslint-disable-next-line no-empty-pattern
test.beforeAll(async ({}, info) => {
  // Before anything starts: other devices' workers never spawn a second server on the port.
  test.skip(info.project.name !== DEVICE, 'one device: no page involved');
  server = spawn(
    process.execPath,
    [resolve(__dirname, '../dist/apps/web/server.js')],
    {
      env: {
        ...process.env,
        PORT: String(WEB_EVENTS_PORT),
        HOSTNAME: '127.0.0.1',
        API_PUBLIC_READ_URL: `http://127.0.0.1:${STUB_PORT}`,
        SITE_URL: `http://localhost:${WEB_EVENTS_PORT}`,
        SITE_ENVIRONMENT: 'dev',
        E2E_FIXTURES: 'true',
        E2E_NOW,
        // Saved copies of the stories page only, kept for the whole run.
        E2E_PAGE_CACHE: JSON.stringify({ '/stories': 3600 }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  server.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  server.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  await expect
    .poll(
      async () => (await fetch(`${url}/health`).catch(() => undefined))?.status,
      { timeout: 30_000 },
    )
    .toBe(200);
});

test.afterAll(async () => {
  const child = server;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill();
  await exited;
});

const entries = (): Entry[] =>
  output
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Entry);

/** The request events written so far for `path`. */
const eventsFor = (path: string): Entry[] =>
  entries().filter(
    (e) => e['event'] === 'request' && e.http?.['path'] === path,
  );

/** The search events written so far for the words `q`. */
const searchesFor = (q: string): Entry[] =>
  entries().filter((e) => e['event'] === 'search' && e.search?.['q'] === q);

/** Fetches a page to its end; its status and body. */
async function load(path: string): Promise<{ status: number; body: string }> {
  const res = await fetch(`${url}${path}`);
  return { status: res.status, body: await res.text() };
}

test('a page request’s event has its route pattern, status and whole time, written once (LG-2)', async () => {
  expect((await load('/about')).status).toBe(200);
  await expect.poll(() => eventsFor('/about').length).toBe(1);
  const [event] = eventsFor('/about');
  expect(event).toMatchObject({
    severity: 'INFO',
    outcome: 'ok',
    service: { name: 'web' },
    http: { method: 'GET', route: '/about', status_code: 200 },
  });
  const http = event.http as { duration_ms: number; proxy_ms: number };
  expect(http.duration_ms).toBeGreaterThanOrEqual(http.proxy_ms);
  expect(event['message']).toMatch(/^GET \/about 200 in \d+ ms$/);
});

test('a missing page’s event says not found, with Next’s route for it (LG-2)', async () => {
  expect((await load('/no-such-page')).status).toBe(404);
  await expect.poll(() => eventsFor('/no-such-page').length).toBe(1);
  expect(eventsFor('/no-such-page')[0]).toMatchObject({
    outcome: 'not_found',
    http: { route: '/_not-found', status_code: 404 },
  });
});

test('a missing story streamed with 200 is logged with the 200 it sent, its outcome not found (LG-2)', async () => {
  // Next sends the story page's status before it learns the story is missing: the visitor gets
  // 200 and the "not found" page. The event keeps both: what was sent, and what it was.
  const { status, body } = await load('/stories/no-such-story');
  expect(status).toBe(200);
  expect(body).toContain('NEXT_HTTP_ERROR_FALLBACK;404');
  await expect.poll(() => eventsFor('/stories/no-such-story').length).toBe(1);
  const [event] = eventsFor('/stories/no-such-story');
  expect(event).toMatchObject({
    outcome: 'not_found',
    http: { route: '/stories/[slug]', status_code: 200 },
  });
  expect(event['message']).toMatch(/^GET \/stories\/\[slug\] 200 in \d+ ms$/);
});

test('a search’s event says how many stories it found, also from the saved page, once per search (LG-2g)', async () => {
  const found = await load('/stories?q=walking');
  expect(found.status).toBe(200);
  const none = await load('/stories?q=nothing-matches-this');
  expect(none.status).toBe(200);
  // The same words again: answered from the page's saved copy (its list's snapshot id is made
  // when the page is rendered, so the same id means the same copy), and still counted.
  const again = await load('/stories?q=walking');
  const snapshot = (body: string) =>
    /snapshot\\?":\\?"([0-9a-f-]{36})/.exec(body)?.[1];
  expect(snapshot(found.body)).toBeDefined();
  expect(snapshot(again.body)).toBe(snapshot(found.body));

  await expect.poll(() => searchesFor('walking').length).toBe(2);
  await expect.poll(() => searchesFor('nothing-matches-this').length).toBe(1);
  for (const entry of searchesFor('walking')) {
    expect(entry).toMatchObject({
      service: { name: 'web' },
      outcome: 'ok',
      search: { result_count: 1 },
    });
    expect(entry['ref']).toBeUndefined();
  }
  expect(searchesFor('nothing-matches-this')[0]).toMatchObject({
    search: { result_count: 0 },
  });
  // Still one search event for each search, after both ends of every request have arrived.
  await expect.poll(() => eventsFor('/stories').length).toBe(3);
  expect(searchesFor('walking')).toHaveLength(2);
});
