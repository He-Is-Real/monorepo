import { request as httpRequest } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { WEBSITE_KEY_HEADER } from '@heisreal/http';
import { TestDatabase } from '@heisreal/database/integration-testing';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import { startPublicRead } from './app';

const MINUTE = 60_000;
// REQ-LIM-002's numbers, as the rule states them (never read from the code's own table).
const PER_ADDRESS = 120;
const WEBSITE = 3000;
const KEY = 'test-website-key-0123456789abcdef';

/** Our generic server error, the only thing a limited caller sees. */
const GENERIC = {
  type: 'about:blank',
  title: 'Internal server error',
  status: 500,
};

/**
 * Rate limits on api-public-read (Joel 2026-11-21) through its real AppModule: each
 * address has `publicReads`; web's own server, with the website key, shares the large `website`
 * allowance. The clock is the test's: nothing waits on real time. Every answer, the
 * limited one included, is checked against the contract (app.ts). The app is set up as main.ts
 * sets it up, and its wide events are kept here instead of stdout.
 */
describe('api-public-read rate limits', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;
  let clock: number;
  const entries: Record<string, unknown>[] = [];
  const sink: LogSink = { write: (_severity, entry) => entries.push(entry) };
  const sinksBefore = [...LOG_SINKS];

  beforeAll(async () => {
    t = await TestDatabase.create();
    clock = Date.UTC(2026, 10, 21, 12);
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    ({ app, url } = await startPublicRead(t, undefined, undefined, {
      rateLimits: { now: () => clock, websiteKey: KEY },
      asMain: true,
    }));
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
  });

  const read = (ip: string, headers: Record<string, string> = {}) =>
    fetch(`${url}/v1/themes`, {
      headers: { 'x-forwarded-for': ip, ...headers },
    });

  async function readTimes(
    ip: string,
    times: number,
    headers: Record<string, string> = {},
  ) {
    for (let i = 0; i < times; i++) {
      const res = await read(ip, headers);
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
  }

  it('gives a caller over the limit only the generic error, until the window slides on (REQ-LIM-002, REQ-LIM-019)', async () => {
    const ip = '203.0.113.10';
    await readTimes(ip, PER_ADDRESS);
    const limited = await read(ip);
    expect(limited.status).toBe(500);
    expect(limited.headers.get('content-type')).toMatch(
      /^application\/problem\+json/,
    );
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(limited.headers.get('retry-after')).toBeNull();
    expect(await limited.json()).toEqual(GENERIC);
    // Other addresses read as usual.
    expect((await read('203.0.113.11')).status).toBe(200);

    clock += 3 * MINUTE;
    expect((await read(ip)).status).toBe(200);
  });

  it('counts a request once, on routes two controllers share a path with', async () => {
    const ip = '203.0.113.12';
    for (let i = 0; i < PER_ADDRESS; i++) {
      const path = i % 2 ? '/v1/stories' : '/v1/stories/no-such-story';
      const res = await fetch(`${url}${path}`, {
        headers: { 'x-forwarded-for': ip },
      });
      expect(res.status).not.toBe(500);
      await res.arrayBuffer();
    }
    expect((await read(ip)).status).toBe(500);
    clock += 3 * MINUTE;
  });

  it("gives web's server, with the website key, one large shared allowance (REQ-LIM-002, REQ-LIM-017)", async () => {
    // Many visitors' reads arrive from web's addresses; the allowance is shared, whatever the
    // address.
    await readTimes('198.51.100.20', PER_ADDRESS * 2, {
      [WEBSITE_KEY_HEADER]: KEY,
    });
    await readTimes('198.51.100.21', WEBSITE - PER_ADDRESS * 2, {
      [WEBSITE_KEY_HEADER]: KEY,
    });
    const limited = await read('198.51.100.22', { [WEBSITE_KEY_HEADER]: KEY });
    expect(limited.status).toBe(500);
    expect(await limited.json()).toEqual(GENERIC);
    clock += 3 * MINUTE;
  });

  it('counts a caller with a wrong key per address, like anyone else (REQ-LIM-017)', async () => {
    const ip = '198.51.100.30';
    await readTimes(ip, PER_ADDRESS, { [WEBSITE_KEY_HEADER]: 'not-the-key' });
    const limited = await read(ip, { [WEBSITE_KEY_HEADER]: 'not-the-key' });
    expect(limited.status).toBe(500);
    expect(await limited.json()).toEqual(GENERIC);
    clock += 3 * MINUTE;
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
    await (await read(marker)).arrayBuffer();
    await vi.waitFor(() => {
      const found = entries.some(
        (e) => (e['client'] as { ip?: string } | undefined)?.ip === marker,
      );
      if (!found) throw new Error('not yet');
    });
  }

  /** A read with a JSON body, as a script could send one (fetch sends none with GET). */
  function readWithBody(
    ip: string,
    body: string,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      let answered = false;
      const req = httpRequest(
        `${url}/v1/themes`,
        {
          method: 'GET',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            'x-forwarded-for': ip,
          },
        },
        (res) => {
          answered = true;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      // The service may answer before it has read the body, and close the connection.
      req.on('error', (err) => {
        if (!answered) reject(err);
      });
      req.end(body);
    });
  }

  it("logs only an address's first refusal in each minute, naming the group and never the address (REQ-LIM-021)", async () => {
    freshMinute();
    const before = limitedLines().length;
    const ip = '203.0.113.70';
    await readTimes(ip, PER_ADDRESS);
    for (let i = 0; i < 5; i++) {
      const res = await read(ip);
      expect(res.status).toBe(500);
      await res.arrayBuffer();
    }
    await settled();
    const lines = limitedLines().slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['rate_limit']).toEqual({
      group: 'publicReads',
      decision: 'refused',
    });
    expect(JSON.stringify(lines[0])).not.toContain(ip);

    // A minute on, the address is still over (its earlier reads still count): its first refusal
    // in this minute is logged, the rest are not.
    clock += MINUTE;
    for (let i = 0; i < 3; i++) {
      const res = await read(ip);
      expect(res.status).toBe(500);
      await res.arrayBuffer();
    }
    await settled();
    expect(limitedLines().slice(before)).toHaveLength(2);
    expect(JSON.stringify(limitedLines().slice(before))).not.toContain(ip);
  });

  it('refuses an address over its limit before reading the body: broken and oversized bodies get only the generic error and write no line (REQ-LIM-021, REQ-LIM-019)', async () => {
    freshMinute();
    // Under the limit the body is still read: broken JSON is a 400.
    expect((await readWithBody('203.0.113.71', '{')).status).toBe(400);

    const ip = '203.0.113.72';
    await readTimes(ip, PER_ADDRESS);
    // The first refusal is the one line this minute.
    expect((await read(ip)).status).toBe(500);
    await settled();
    const before = entries.length;
    for (const body of ['{', 'x'.repeat(2_000_000)]) {
      for (let i = 0; i < 3; i++) {
        const res = await readWithBody(ip, body);
        expect(res.status).toBe(500);
        expect(JSON.parse(res.body)).toEqual(GENERIC);
      }
    }
    await settled();
    // Only the marker request's own line since.
    const since = entries.slice(before);
    expect(since).toHaveLength(1);
    expect(JSON.stringify(since)).not.toContain(ip);
  });
});
