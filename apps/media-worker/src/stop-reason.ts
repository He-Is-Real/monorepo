import { getSystemErrorMap } from 'node:util';

/**
 * Why the worker stopped, for its `stopped` line (main.ts). Only our own words and
 * the few checked facts below are written, never an error's message, cause or stack (the
 * writing-logs skill).
 */

/** A start-up failure in our own words: fixed text and setting names, never a value. */
export class StartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartError';
  }
}

/** What the worker was doing; the `stopped` line names it when the error isn't our own. */
export type Stage =
  'settings' | 'sign_in' | 'secrets' | 'recogniser' | 'running';

/** Node's text codes worth telling apart, beside the system's own (ENOENT, ECONNREFUSED…). */
const NODE_CODES = new Set([
  'ERR_INVALID_URL',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  ...[...getSystemErrorMap().values()].map(([name]) => name),
]);

/** Google's services the worker calls; which one failed tells a refused right from a sign-in. */
const GOOGLE_HOSTS = new Set([
  'sts.mtls.googleapis.com',
  'iamcredentials.mtls.googleapis.com',
  'cloudresourcemanager.googleapis.com',
  'secretmanager.googleapis.com',
  'logging.googleapis.com',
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

function httpStatus(err: unknown): number | undefined {
  const status = at(err, 'status') ?? at(at(err, 'response'), 'status');
  return Number.isInteger(status) &&
    Number(status) >= 100 &&
    Number(status) < 600
    ? Number(status)
    : undefined;
}

/** The Google service a failed request was for, when it is one we know. */
function googleHost(err: unknown): string | undefined {
  const url = at(at(err, 'config'), 'url');
  if (typeof url !== 'string' && !(url instanceof URL)) return undefined;
  const host = URL.parse(String(url))?.hostname;
  return host && GOOGLE_HOSTS.has(host) ? host : undefined;
}

/** The class's own name: `err.name` is a plain property that anyone may set. */
function className(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const { constructor } = Object.getPrototypeOf(err) as {
    constructor?: { name?: unknown };
  };
  return typeof constructor?.name === 'string' ? constructor.name : 'Error';
}

export function stopReason(
  err: unknown,
  stage: Stage,
): Record<string, unknown> {
  if (err instanceof StartError) return { code: err.message };
  const code = knownCode(at(err, 'code'));
  const status = httpStatus(err);
  const host = googleHost(err);
  return {
    code: `failed_in_${stage}`,
    error: {
      type: className(err),
      ...(code === undefined ? {} : { code }),
    },
    ...(status === undefined ? {} : { http: { status_code: status } }),
    ...(host ? { detail: host } : {}),
  };
}
