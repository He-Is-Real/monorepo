import type { INestApplication } from '@nestjs/common';
import { wideEvents } from '@heisreal/http/wide-events';

/** The enrol route: anyone on the internet can call it. */
export const ENROL_PATH = '/v1/enrolments';

/**
 * One wide event per request, started before anything else can refuse it (libs/http). The route
 * is open to anyone, so its request body is never logged, not even on a refusal: a refusal adds
 * only the machine name and its key's SHA-256 (enrolments.controller.ts).
 */
export function configure(app: INestApplication): void {
  app.use(
    wideEvents('worker-enrol', 'request', { bodyNeverLogged: [ENROL_PATH] }),
  );
}
