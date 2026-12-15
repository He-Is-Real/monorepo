import type { NextRequest } from 'next/server';
import { e2eFixtures } from '@/lib/config';
import { heldRequests } from '@/lib/request-end';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * e2e only (`E2E_FIXTURES=true`; OpenTofu never sets it, so a deployed site answers 404):
 * `GET /e2e-held-requests?trace=<32 hex>` answers `{ held }`, how many requests with that trace
 * id are waiting for their page now (lib/request-end.ts). The shared-trace test in
 * e2e/request-events.e2e.ts waits on it until both its requests are held before ending either,
 * so the two surely overlap on the server.
 */
export function GET(request: NextRequest) {
  const trace = request.nextUrl.searchParams.get('trace') ?? '';
  if (!e2eFixtures() || !/^[0-9a-f]{32}$/.test(trace))
    return new Response(null, { status: 404, headers: NO_STORE });
  return Response.json({ held: heldRequests(trace) }, { headers: NO_STORE });
}
