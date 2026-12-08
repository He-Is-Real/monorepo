import type { INestApplication } from '@nestjs/common';
import { useSecurityHeaders } from '@heisreal/http';
import { apiUserWideEvents } from './wide-events';

/**
 * What main.ts adds to the app, which is made with `API_OPTIONS` (libs/http: no Nest body
 * parsers); the tests that need the service as it runs call it the same way. A request then
 * meets, in order: its wide event (started before anything else can refuse it), the security
 * headers, then the app module's middleware: the rate limits, then the body parsers (which keep
 * the raw body for the webhooks' signatures), so an address over its limit is refused before its
 * body is read (REQ-LIM-021).
 */
export function configure(app: INestApplication): void {
  app.use(apiUserWideEvents());
  useSecurityHeaders(app);
}
