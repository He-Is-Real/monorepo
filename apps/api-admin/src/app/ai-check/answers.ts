import { HttpStatus } from '@nestjs/common';
import { ifNoneMatches, ProblemException, weakETag } from '@heisreal/http';
import type { Response } from 'express';
import type { Area } from './rating-configs.store';

export const iso = (d: string) => new Date(d).toISOString();

/** A field error, as RFC 9457 `errors[]`. Never quotes what was sent. */
export const invalid = (pointer: string, code: string, message: string) =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    [{ pointer, code, message }],
  );

/** A query's `ETag` and `Cache-Control`; `undefined` (and `304`) if the client has it. */
export function conditional<T>(
  res: Response,
  body: T,
  ifNoneMatch: string | undefined,
): T | undefined {
  const etag = weakETag(body);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('ETag', etag);
  if (ifNoneMatches(ifNoneMatch, etag)) {
    res.status(HttpStatus.NOT_MODIFIED);
    return undefined;
  }
  return body;
}

/** Each area its configuration asked about, in its order, with the score it got. */
export const scored = (
  areas: Area[],
  scores: Record<string, number> | null | undefined,
) =>
  scores
    ? areas.flatMap(({ key, title, guidance }) =>
        scores[key] === undefined
          ? []
          : [{ key, title, guidance, score: scores[key] }],
      )
    : [];
