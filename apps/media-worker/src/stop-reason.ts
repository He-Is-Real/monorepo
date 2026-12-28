import { errorCode, httpStatus } from '@heisreal/worker-identity/client';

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
  const code = errorCode(err);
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
