/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { GET } from './route';

const TRACE = '0123456789abcdef0123456789abcdef';
const get = (trace = TRACE) =>
  GET(new NextRequest(`http://localhost/e2e-held-requests?trace=${trace}`));

// A test-only route: a deployed site (no E2E_FIXTURES) must never answer it.
describe('GET /e2e-held-requests (e2e only)', () => {
  const before = process.env['E2E_FIXTURES'];
  afterEach(() => {
    if (before === undefined) delete process.env['E2E_FIXTURES'];
    else process.env['E2E_FIXTURES'] = before;
  });

  it('is not there without the e2e fixtures', async () => {
    delete process.env['E2E_FIXTURES'];
    expect((await get()).status).toBe(404);
  });

  it('with them, says how many requests with the trace are held, and refuses anything but a trace id', async () => {
    process.env['E2E_FIXTURES'] = 'true';
    const res = await get();
    expect([res.status, await res.json()]).toEqual([200, { held: 0 }]);
    expect((await get('not-a-trace')).status).toBe(404);
  });
});
