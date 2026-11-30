import { type ChildProcess, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_NOW, STUB_PORT, WEB_EVENTS_PORT } from './servers';

// The website's request event carries the page's route pattern, status and whole time, like
// the APIs' events (writing-logs skill), so the dashboards count the website in failure share
// and p95. The proxy starts the event and it is written once the page is sent
// (src/lib/request-end.ts). The built server runs here with its stdout read, as on Cloud Run.
// Not about the screen: one device.

// One server on one port for both tests: they run in one worker, in order.
test.describe.configure({ mode: 'serial' });

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    info.project.name !== 'desktop-1280',
    'one device: no page involved',
  );
});

type Entry = Record<string, unknown> & {
  http?: Record<string, unknown>;
};

const url = `http://127.0.0.1:${WEB_EVENTS_PORT}`;
let server: ChildProcess;
let output = '';

test.beforeAll(async () => {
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

test.afterAll(() => {
  server?.kill();
});

/** The request events written so far for `path`. */
const eventsFor = (path: string): Entry[] =>
  output
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Entry)
    .filter((e) => e['event'] === 'request' && e.http?.['path'] === path);

test('a page request’s event has its route pattern, status and whole time, written once (LG-2)', async () => {
  const res = await fetch(`${url}/about`);
  expect(res.status).toBe(200);
  await res.text();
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
  const res = await fetch(`${url}/no-such-page`);
  expect(res.status).toBe(404);
  await res.text();
  await expect.poll(() => eventsFor('/no-such-page').length).toBe(1);
  expect(eventsFor('/no-such-page')[0]).toMatchObject({
    outcome: 'not_found',
    http: { route: '/_not-found', status_code: 404 },
  });
});
