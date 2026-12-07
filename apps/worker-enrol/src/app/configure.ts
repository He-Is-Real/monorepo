import type { NestApplicationOptions } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RateLimits } from '@heisreal/http';
import { wideEvents } from '@heisreal/http/wide-events';

/** The enrol route: anyone on the internet can call it. */
export const ENROL_PATH = '/v1/enrolments';

/**
 * Nest's own body parsers are off: {@link configure} adds them after the rate limiter, so an
 * address over its limit is refused before its body is read (REQ-LIM-031).
 */
export const APP_OPTIONS: NestApplicationOptions = { bodyParser: false };

/**
 * The request's path through the service, in order (the app is made with {@link APP_OPTIONS}):
 *
 * 1. One wide event per request, started before anything else can refuse it (libs/http). The
 *    route is open to anyone, so its request body is never logged, not even on a refusal: a
 *    refusal adds only the machine name and its key's SHA-256 (enrolments.controller.ts).
 * 2. The rate limit, each address 10 tries a minute (WES-5; the `enrolments` group in libs/http
 *    limits.ts), on every request: a limited caller's broken or oversized body is never read,
 *    so it can't get a 400 or 413 and a log line of its own.
 * 3. Nest's usual JSON and form parsers, as `bodyParser: true` would add them.
 */
export function configure(app: NestExpressApplication): void {
  app.use(
    wideEvents('worker-enrol', 'request', { bodyNeverLogged: [ENROL_PATH] }),
  );
  app.use(app.get(RateLimits).for('enrolments'));
  app.useBodyParser('json');
  app.useBodyParser('urlencoded', { extended: true });
}
