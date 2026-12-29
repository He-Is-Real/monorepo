import { getSystemErrorMap } from 'node:util';

/**
 * The few checked facts a log line may give about someone else's error (the writing-logs skill):
 * a number or a known code, never its message, cause or stack.
 */

/** A failure in our own words: fixed text and numbers, so a log line may give its message. */
export class IdentityError extends Error {
  override readonly name = 'IdentityError';
}

/** Node's text codes worth telling apart, beside the system's own (ENOENT, ECONNREFUSED…). */
const NODE_CODES = new Set([
  'ENOTFOUND',
  'ERR_INVALID_URL',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  ...[...getSystemErrorMap().values()].map(([name]) => name),
]);

const at = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

/** A number (gRPC, HTTP) or a known Node code; any other text is left out. */
function knownCode(value: unknown): string | number | undefined {
  if (Number.isSafeInteger(value)) return value as number;
  return typeof value === 'string' && NODE_CODES.has(value) ? value : undefined;
}

/** The error's own code, or its cause's (`fetch` puts it there). */
export function errorCode(err: unknown): string | number | undefined {
  return knownCode(at(err, 'code')) ?? knownCode(at(at(err, 'cause'), 'code'));
}

/** The HTTP status an answer had, when there was an answer. */
export function httpStatus(err: unknown): number | undefined {
  const status = at(err, 'status') ?? at(at(err, 'response'), 'status');
  return Number.isInteger(status) &&
    Number(status) >= 100 &&
    Number(status) < 600
    ? Number(status)
    : undefined;
}

/** What went wrong with a request, in fixed words: an answer's status, or why there was none. */
export function requestFailure(err: unknown): string {
  const status = httpStatus(err);
  if (status !== undefined) return `it answered ${status}`;
  if (at(err, 'name') === 'TimeoutError' || at(err, 'code') === 'TimeoutError')
    return 'no answer in time';
  const code = errorCode(err);
  return code === undefined
    ? 'the request failed'
    : `the request failed, ${code}`;
}
