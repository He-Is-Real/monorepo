/**
 * @jest-environment node
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NextRequest } from 'next/server';
import { GET } from './route';

// The sharing box reads a newer consent from this route (lib/load-agreement-texts.ts), and the
// browser counts down the restart from the estimate it forwards (REQ-ERR-024, REQ-ERR-025). The
// e2e tests fake this route's answer in the browser, so this checks the route itself against an
// api-public-read of its own (on a free port, so it shares nothing with the e2e stub) that says
// the database is restarting, in its own words.
describe('GET /agreement-texts while the database restarts', () => {
  const saved = process.env['API_PUBLIC_READ_URL'];
  let upstream: Server;
  const asked: string[] = [];

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      asked.push(req.url ?? '');
      res.writeHead(503, {
        'content-type': 'application/problem+json',
        'retry-after': '61',
      });
      res.end(
        JSON.stringify({
          type: 'about:blank',
          title: 'Service restarting',
          status: 503,
          code: 'service_restarting',
          detail:
            'Our compute is currently restarting. Please try again in a few minutes.',
          restartingSince: '2026-11-07T12:00:00.000Z',
          retryAfterSeconds: 61,
        }),
      );
    });
    await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
    const { port } = upstream.address() as AddressInfo;
    process.env['API_PUBLIC_READ_URL'] = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env['API_PUBLIC_READ_URL'];
    else process.env['API_PUBLIC_READ_URL'] = saved;
    await new Promise((done) => upstream.close(done));
  });

  it('answers 503 service_restarting with api-public-read’s estimate, never kept (REQ-ERR-024, REQ-ERR-025)', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await GET(
      new NextRequest(
        'https://heisreal.example/agreement-texts?document=social-media-sharing-consent&from=1',
      ),
    );
    expect(asked).toEqual([
      '/v1/legal/documents/social-media-sharing-consent',
    ]);
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      code: 'service_restarting',
      retryAfterSeconds: 61,
    });
  });
});
