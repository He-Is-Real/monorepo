/**
 * @jest-environment node
 */
import {
  flushErrorReports,
  reportNoAnswer,
  reportPlayer,
  setErrorReportsUrl,
  waitingErrorReports,
} from './error-reports';

// The retries rule (Joel, 2026-11-27): a "no answer" report is tried three times at most,
// then dropped. No page is offline long enough in the e2e suite, so it is pinned here, without
// waiting for the 30-second timer (each try is a flush, as when the page is back online).
const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

it('drops a report after its third try gets no answer', async () => {
  const tries: string[] = [];
  global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
    tries.push(String(init?.body));
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;
  setErrorReportsUrl('https://api-user.example');
  reportNoAnswer('01936f2e-0000-7000-8000-000000000001');

  await flushErrorReports();
  await flushErrorReports();
  expect(waitingErrorReports()).toHaveLength(1);
  await flushErrorReports();
  expect(waitingErrorReports()).toHaveLength(0);
  expect(tries).toHaveLength(3);

  await flushErrorReports();
  expect(tries).toHaveLength(3);
});

// A player frame left in a hidden page (CPF3 A, Joel 2026-12-11): each report is sent at once,
// under a new UUID v7 reference of its own, with the page's path and the kind, and nothing else
// (never the player's address: it is signed).
it.each(['player_lingered', 'player_restored'] as const)(
  'sends %s at once, with a reference of its own',
  async (kind) => {
    const sent: Record<string, unknown>[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    setErrorReportsUrl('https://api-user.example');
    reportPlayer(kind);
    reportPlayer(kind);
    await flushErrorReports();
    await new Promise((done) => setTimeout(done, 0));

    expect(sent).toEqual([
      { reference: expect.any(String), route: '/', kind },
      { reference: expect.any(String), route: '/', kind },
    ]);
    const [a, b] = sent.map((r) => r['reference']);
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(a).not.toBe(b);
    expect(waitingErrorReports()).toHaveLength(0);
  },
);
