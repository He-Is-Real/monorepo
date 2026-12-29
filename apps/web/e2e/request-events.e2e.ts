import { type ChildProcess, spawn } from 'node:child_process';
import { type ClientRequest, request as httpRequest } from 'node:http';
import { resolve } from 'node:path';
import { expect, test } from './policy-watch';
import {
  E2E_NOW,
  STUB_EVENTS_BASE,
  stubBunny,
  WEB_EVENTS_PORT,
} from './servers';
import { newReference, traceparent } from '../src/lib/reference';

// The website's request event carries the page's route pattern, its result and the whole time,
// like the APIs' events (no status: every page is streamed, so the status sent isn't known), and
// a search's own event the number of stories found (writing-logs skill), so the dashboards count
// the website in failure share and p95 and show searches that found nothing. The proxy starts
// both and they are written once the page is sent (src/lib/request-end.ts). The built server runs
// here with its stdout read, as on Cloud Run, with the stories page kept as a saved copy
// (E2E_PAGE_CACHE), as in production, against a stub of its own (stub-api.mjs).
// Not about the screen: one device, chosen before the servers start.

const DEVICE = 'desktop-1280';

// One server on one port for this file's tests in a shard: one worker runs them, in order. Shards
// can split them, so each test uses paths of its own and never counts another's events.
test.describe.configure({ mode: 'serial' });

type Entry = Record<string, unknown> & {
  http?: Record<string, unknown>;
  search?: Record<string, unknown>;
};

const url = `http://127.0.0.1:${WEB_EVENTS_PORT}`;
let stub: ChildProcess | undefined;
let server: ChildProcess | undefined;
let output = '';
/** Requests the shared-trace test holds open, closed in afterAll if it fails. */
const openRequests = new Set<ClientRequest>();

// eslint-disable-next-line no-empty-pattern
test.beforeAll(async ({}, info) => {
  // Before anything starts: other devices' workers never spawn a second server on the port.
  test.skip(info.project.name !== DEVICE, 'one device: no page involved');
  stub = spawn(process.execPath, [resolve(__dirname, 'stub-api.mjs')], {
    env: {
      ...process.env,
      STUB_PORT: String(STUB_EVENTS_BASE),
      STUB_LIVE_PORT: String(STUB_EVENTS_BASE + 1),
      STUB_DOWN_PORT: String(STUB_EVENTS_BASE + 2),
      STUB_CACHED_PORT: String(STUB_EVENTS_BASE + 3),
      STUB_SLOW_PORT: String(STUB_EVENTS_BASE + 4),
    },
    stdio: 'ignore',
  });
  server = spawn(
    process.execPath,
    [resolve(__dirname, '../dist/apps/web/server.js')],
    {
      env: {
        ...process.env,
        PORT: String(WEB_EVENTS_PORT),
        HOSTNAME: '127.0.0.1',
        API_PUBLIC_READ_URL: `http://127.0.0.1:${STUB_EVENTS_BASE}`,
        SITE_URL: `http://localhost:${WEB_EVENTS_PORT}`,
        SITE_ENVIRONMENT: 'dev',
        E2E_FIXTURES: 'true',
        E2E_NOW,
        ...stubBunny(STUB_EVENTS_BASE),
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

/** Stops a process this file started and waits for it to exit. */
async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill();
  await exited;
}

test.afterAll(async () => {
  // Requests a failed test left open would keep the server from stopping.
  for (const req of openRequests) req.destroy();
  await Promise.all([stop(server), stop(stub)]);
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

/**
 * Fetches a page to its end; its status and body. Every page whose event a test waits for is read
 * to its end: dropped unread, its event can come up to a minute late (request-end.ts, HOLD_MAX_MS).
 */
async function load(
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  const res = await fetch(`${url}${path}`, { headers });
  return { status: res.status, body: await res.text() };
}

test('a page request’s event has its route pattern, result and whole time, and no status, written once (LG-2)', async () => {
  expect((await load('/faqs')).status).toBe(200);
  await expect.poll(() => eventsFor('/faqs').length).toBe(1);
  const [event] = eventsFor('/faqs');
  expect(event).toMatchObject({
    severity: 'INFO',
    outcome: 'ok',
    service: { name: 'web' },
    http: { method: 'GET', route: '/faqs' },
  });
  const http = event.http as { duration_ms: number; proxy_ms: number };
  expect(http.duration_ms).toBeGreaterThanOrEqual(http.proxy_ms);
  expect(http).not.toHaveProperty('status_code');
  expect(event['message']).toMatch(/^GET \/faqs ok in \d+ ms$/);
});

test('a missing page’s event says not found, with Next’s route for it (LG-2)', async () => {
  expect((await load('/no-such-page')).status).toBe(404);
  await expect.poll(() => eventsFor('/no-such-page').length).toBe(1);
  const [event] = eventsFor('/no-such-page');
  expect(event).toMatchObject({
    outcome: 'not_found',
    http: { route: '/_not-found' },
  });
  expect(event.http).not.toHaveProperty('status_code');
});

test('a missing story streamed with 200 is logged as not found, with no status (LG-2)', async () => {
  // Next sends the story page's status before it learns the story is missing: the visitor gets
  // 200 and the "not found" page. The event says what the page was, and no status: the one
  // sent isn't known, and Next's own (404) was never sent.
  const { status, body } = await load('/stories/no-such-story');
  expect(status).toBe(200);
  expect(body).toContain('NEXT_HTTP_ERROR_FALLBACK;404');
  await expect.poll(() => eventsFor('/stories/no-such-story').length).toBe(1);
  const [event] = eventsFor('/stories/no-such-story');
  expect(event).toMatchObject({
    outcome: 'not_found',
    http: { route: '/stories/[slug]' },
  });
  expect(event.http).not.toHaveProperty('status_code');
  expect(event['message']).toMatch(
    /^GET \/stories\/\[slug\] not_found in \d+ ms$/,
  );
});

test('a page event says whether Clerk’s __client_uat holds a sign-in time, and never writes a cookie (LGG-1)', async () => {
  // The two pages are this test's own. The session cookie rides along, as it does on the site.
  for (const [path, cookie] of [
    ['/contact', '__client_uat=1764672001; __session=e2e-session-value'],
    ['/terms', '__client_uat=0; __session=e2e-session-value'],
  ] as const) {
    expect((await load(path, { cookie })).status).toBe(200);
  }
  await expect.poll(() => eventsFor('/contact').length).toBe(1);
  await expect.poll(() => eventsFor('/terms').length).toBe(1);
  expect(eventsFor('/contact')[0]['user']).toEqual({ signed_in: true });
  expect(eventsFor('/terms')[0]['user']).toEqual({ signed_in: false });
  expect(output).not.toContain('1764672001');
  expect(output).not.toContain('e2e-session-value');
  expect(output).not.toContain('__client_uat');
});

/**
 * A POST to `path` whose body is left unfinished: Next waits for the whole body before the page
 * runs, so the request stays open (no timeout of ours applies; Node's own is 5 minutes) until
 * `end()`, which resolves with the status sent.
 */
function openRequest(
  path: string,
  traceparent: string,
): { end: () => Promise<number> } {
  let req: ClientRequest;
  const status = new Promise<number>((done, fail) => {
    req = httpRequest(`${url}${path}`, {
      method: 'POST',
      headers: {
        traceparent,
        'content-type': 'text/plain',
        'transfer-encoding': 'chunked',
      },
    });
    req.on('response', (res) => {
      res.resume();
      res.on('end', () => done(res.statusCode ?? 0));
    });
    req.on('error', fail);
    req.on('close', () => openRequests.delete(req));
    openRequests.add(req);
    req.write('x');
  });
  return {
    end: () => {
      req.end();
      return status;
    },
  };
}

test('two requests in flight with one visitor-sent trace each get their own page’s route, result and time, never the other’s (LG-2)', async () => {
  // A visitor can send the same traceparent on several requests. Both requests here stay open
  // until the test ends their bodies, so neither page can end first, whatever the load.
  const traceparent = '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01';
  const ref = '01234567-89ab-cdef-0123-456789abcdef';
  const shared = (path: string) =>
    eventsFor(path).filter((e) => e['ref'] === ref);
  const donate = openRequest('/donate', traceparent);
  const missing = openRequest('/no-such-page-shared-trace', traceparent);

  // Both are held on the server, waiting for their own pages, before either ends: the server
  // says so (an e2e-only route), so the two surely overlap there. Neither is written yet.
  await expect
    .poll(async () => {
      const res = await fetch(
        `${url}/e2e-held-requests?trace=0123456789abcdef0123456789abcdef`,
      );
      return ((await res.json()) as { held: number }).held;
    })
    .toBe(2);
  expect(shared('/donate')).toHaveLength(0);
  expect(shared('/no-such-page-shared-trace')).toHaveLength(0);

  // Each page ends with its own result (a page takes no POST; a missing page), and each event
  // is written once, when its own page ends, with that page's route, result and time.
  expect(await missing.end()).toBe(404);
  await expect.poll(() => shared('/no-such-page-shared-trace').length).toBe(1);
  expect(await donate.end()).toBe(405);
  await expect.poll(() => shared('/donate').length).toBe(1);
  // Any second write would come with the response; a request after them is written after it
  // (one server, one stdout).
  expect((await load('/get-ready')).status).toBe(200);
  await expect.poll(() => eventsFor('/get-ready').length).toBe(1);
  expect(shared('/donate')).toHaveLength(1);
  expect(shared('/no-such-page-shared-trace')).toHaveLength(1);
  const [notFound] = shared('/no-such-page-shared-trace');
  expect(notFound).toMatchObject({
    outcome: 'not_found',
    http: { method: 'POST', route: '/_not-found' },
  });
  const [donated] = shared('/donate');
  expect(donated.http).toMatchObject({ method: 'POST' });
  // Never the other request's page.
  expect(donated.http?.['route']).not.toBe('/_not-found');
  expect(donated['outcome']).not.toBe('not_found');
  for (const event of [notFound, donated]) {
    expect(event.http).toHaveProperty('duration_ms');
    expect(event.http).not.toHaveProperty('status_code');
  }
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

/** A GET of `path` sent with `traceparent`; resolves with its status once read to its end. */
function getWithTrace(path: string, traceparent: string): Promise<number> {
  return new Promise<number>((done, fail) => {
    const req = httpRequest(`${url}${path}`, { headers: { traceparent } });
    req.on('response', (res) => {
      res.resume();
      res.on('end', () => done(res.statusCode ?? 0));
    });
    req.on('error', fail);
    req.on('close', () => openRequests.delete(req));
    openRequests.add(req);
    req.end();
  });
}

const stubUrl = `http://127.0.0.1:${STUB_EVENTS_BASE}`;

/** The keys of the searches the stub holds (stub-api.mjs, "held"). */
const heldSearches = async (): Promise<string[]> =>
  (
    (await (await fetch(`${stubUrl}/__test/held-searches`)).json()) as {
      keys: string[];
    }
  ).keys;

/** Lets the stub answer the held search `key`: its stories, or a 503 when `fail`. */
const releaseSearch = async (key: string, fail = false) => {
  const res = await fetch(
    `${stubUrl}/__test/release-search/${key}${fail ? '?fail' : ''}`,
    { method: 'POST' },
  );
  expect(res.status).toBe(204);
};

test('two searches in flight with one visitor-sent trace never carry each other’s story count (LG-2g)', async () => {
  // The stub holds each search's stories until the test releases them, so both pages are
  // rendering at once, whatever the load: the first one's proxy has run and its page is waiting
  // when the second arrives with the same traceparent.
  const traceparent = '00-0fedcba98765432100fedcba98765432-0fedcba987654321-01';
  const ref = '0fedcba9-8765-4321-00fe-dcba98765432';
  // One story has these words, and none has the others.
  const found = 'walking held-sharedone';
  const none = 'nothing-matches-this held-sharedtwo';
  const first = getWithTrace(
    `/stories?q=${encodeURIComponent(found)}`,
    traceparent,
  );
  await expect.poll(heldSearches).toContain('sharedone');
  const second = getWithTrace(
    `/stories?q=${encodeURIComponent(none)}`,
    traceparent,
  );
  await expect.poll(heldSearches).toContain('sharedtwo');

  // The second page shows its stories (none) while the first still waits. Then the first one's
  // stories fail, so its page never counts any: a count on its search event could only be the
  // second's (a page's own count, set last, would hide that).
  await releaseSearch('sharedtwo');
  expect(await second).toBe(200);
  await releaseSearch('sharedone', true);
  await first;
  // Any write after the pages end would come with the response; a request after them is
  // written after it (one server, one stdout).
  expect((await load('/about')).status).toBe(200);
  await expect.poll(() => eventsFor('/about').length).toBe(1);

  // One search event each, with its own count or none: never the other's.
  expect(searchesFor(found)).toHaveLength(1);
  expect(searchesFor(none)).toHaveLength(1);
  expect(searchesFor(found)[0].search).not.toHaveProperty('result_count');
  expect([undefined, 0]).toContain(
    searchesFor(none)[0].search?.['result_count'],
  );
  // And one request event each, in the visitor's trace.
  expect(eventsFor('/stories').filter((e) => e['ref'] === ref)).toHaveLength(2);
});

test('agreement texts that fail on web’s server are logged under the reference the browser sent, the one the step shows (REQ-ERR-010, LG-2)', async () => {
  // The browser makes the reference before the call and sends it as the traceparent
  // (lib/load-agreement-texts.ts); api-public-read is down, so web's server answers 503.
  const reference = newReference();
  await fetch(`http://127.0.0.1:${STUB_EVENTS_BASE}/__test/fail`, {
    method: 'POST',
  });
  try {
    expect(
      await getWithTrace(
        '/agreement-texts?document=terms-of-use',
        traceparent(reference),
      ),
    ).toBe(503);
  } finally {
    await fetch(`http://127.0.0.1:${STUB_EVENTS_BASE}/__test/recover`, {
      method: 'POST',
    });
  }
  await expect.poll(() => eventsFor('/agreement-texts').length).toBe(1);
  expect(eventsFor('/agreement-texts')[0]).toMatchObject({
    ref: reference,
    outcome: 'error',
    http: { method: 'GET', route: '/agreement-texts' },
  });
});
