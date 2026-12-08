import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NestApplicationOptions } from '@nestjs/common';
import {
  json,
  type Request,
  type RequestHandler,
  type Response,
  urlencoded,
} from 'express';

/**
 * How the APIs are made, in main.ts and in their tests alike: without Nest's own body parsers.
 * Nest adds those (and anything given to `app.useBodyParser`) ahead of every module middleware,
 * so they would read the body before the rate limiters in the app module run. Each API gives
 * its parsers' options to `RateLimitModule.forRoot({ bodyParsers })` and its app module applies
 * `rateLimits.bodyParsers()` after its limiters: an address over its limit is refused before its
 * body is read, so a broken or oversized body can't earn it a 400 or 413 and a log line of its
 * own (REQ-LIM-019, REQ-LIM-021).
 */
export const API_OPTIONS = {
  bodyParser: false,
} as const satisfies NestApplicationOptions;

export interface BodyParserOptions {
  /**
   * Keep the exact bytes read as `req.rawBody`, as Nest's `rawBody: true` does: for webhooks
   * whose signature covers them (api-user).
   */
  rawBody?: boolean;
  /** express.json's own options, where an API needs more than its defaults (api-admin). */
  json?: { limit?: number | string; type?: string | string[] };
}

/**
 * The JSON and form parsers Nest's default `bodyParser: true` adds (Express's own, forms with
 * `extended: true`, `rawBody` the way Nest keeps it), as middleware for the app module to apply
 * after its rate limiters, for every route (`RateLimits.bodyParsers`).
 */
export function bodyParsers({
  rawBody = false,
  json: jsonOptions = {},
}: BodyParserOptions = {}): RequestHandler[] {
  const verify = rawBody ? keepRawBody : undefined;
  return [
    json({ ...jsonOptions, verify }),
    urlencoded({ extended: true, verify }),
  ];
}

/**
 * Runs `parsers` on the request one after another, then `done`. A body they refuse (broken,
 * too large) is left unread and their error dropped: the caller answers the same either way.
 */
export function readBody(
  parsers: readonly RequestHandler[],
  req: Request,
  res: Response,
  done: () => void,
): void {
  const run = (index: number): void => {
    const parser = parsers[index];
    if (!parser) return done();
    parser(req, res, (err?: unknown) => (err ? done() : run(index + 1)));
  };
  run(0);
}

function keepRawBody(
  req: IncomingMessage & { rawBody?: Buffer },
  _res: ServerResponse,
  body: Buffer,
): void {
  if (Buffer.isBuffer(body)) req.rawBody = body;
}
