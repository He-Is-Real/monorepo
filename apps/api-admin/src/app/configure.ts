import type { INestApplication } from '@nestjs/common';
import { useSecurityHeaders, wideEvents } from '@heisreal/http';

/**
 * What main.ts adds to the app, which is made with `API_OPTIONS` (libs/http: no Nest body
 * parsers); the tests that need the service as it runs call it the same way. A request then
 * meets, in order: its wide event (started before anything else can refuse it), the security
 * headers, then the app module's middleware: the `staffRefused` limit, which refuses an address
 * over it before sign-in is checked or its body is read (REQ-LIM-007), then the body parsers.
 */
export function configure(app: INestApplication): void {
  // The AI check's prompt and areas are private, so nothing sent to these routes is logged (AIM-8).
  app.use(
    wideEvents('api-admin', 'request', {
      bodyNeverLogged: ['/v1/admin/rating-configs/*'],
    }),
  );
  useSecurityHeaders(app);
}
