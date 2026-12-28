/**
 * Renewal (self-renewing worker certificates; Joel, 2026-11-08: a new key and certificate every 6 hours, each valid 24 hours,
 * both settings): make a new key, ask the signing service for a certificate for it (proving the
 * current one with the current key), check what came back, swap it in, delete the old key.
 * A copied certificate dies within its lifetime; the key it belongs to is gone the moment the
 * new pair is renamed over it.
 *
 * The new key is saved (keys/pending.pem) before it is sent, and every retry sends that same key
 * until its certificate is installed: if the signing service issued one but the reply was lost,
 * the retry gets that same certificate back (Joel, 2026-11-09).
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  X509Certificate,
} from 'node:crypto';
import { MAX_TRIES } from '@heisreal/logging';
import { retryLimitFields } from '@heisreal/logging/event';
import { renewalRequest, type RenewalRequest } from '../index';
import { errorCode, IdentityError, requestFailure } from './failure';
import type { IdentityStore } from './store';

/** Sends a renewal to the signing service and returns the new certificate (PEM). */
export type RequestCertificate = (request: RenewalRequest) => Promise<string>;

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;
/** A retry close to expiry still waits this long, so a refusing service isn't hammered. */
const MIN_RETRY_MS = 10_000;
/** Node's timers take at most 2^31-1 ms (about 24.8 days); longer ones fire at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

const spki = (key: KeyObject) =>
  key.export({ type: 'spki', format: 'der' }) as Buffer;

/**
 * The key to ask a certificate for: the saved pending one, or a new one saved first. A pending
 * key that is already the current certificate's (stopped between installing and tidying up) or
 * can't be read is replaced.
 */
async function nextKey(
  store: IdentityStore,
  currentCert: X509Certificate,
): Promise<{ privateKey: KeyObject; publicKey: KeyObject }> {
  const saved = await store.pending();
  let reuse: { privateKey: KeyObject; publicKey: KeyObject } | null = null;
  if (saved !== null) {
    try {
      const privateKey = createPrivateKey(saved);
      const publicKey = createPublicKey(privateKey);
      if (!spki(publicKey).equals(spki(currentCert.publicKey))) {
        reuse = { privateKey, publicKey };
      }
    } catch {
      // Unreadable: a new one below.
    }
  }
  if (reuse) {
    // An earlier try may have stopped before its save was durable: make sure, every time, before
    // the key is sent (a failure here stops this try, as it would for a new key).
    await store.syncPending();
    return reuse;
  }
  const next = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  await store.savePending(
    next.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  );
  return next;
}

function readCertificate(pem: string): X509Certificate {
  try {
    return new X509Certificate(pem);
  } catch {
    throw new IdentityError(
      'the signing service returned something that is not a certificate',
    );
  }
}

/** Why a renewal failed: our own words, or for anyone else's error no more than a known code. */
function renewalFailure(err: unknown): string {
  if (err instanceof IdentityError) return err.message;
  const code = errorCode(err);
  return code === undefined
    ? 'unexpected failure'
    : `unexpected failure, ${code}`;
}

/** Renews once. Returns the new certificate's expiry. */
export async function renewOnce(
  store: IdentityStore,
  requestCertificate: RequestCertificate,
): Promise<{ notAfter: Date }> {
  const current = await store.current();
  const currentCert = new X509Certificate(current.certificate);
  const next = await nextKey(store, currentCert);
  const pem = await requestCertificate(
    renewalRequest(
      current.certificate,
      createPrivateKey(current.key),
      next.publicKey,
    ),
  );
  // Use it only if it is what we asked for: our authority, our name, our new key.
  const cert = readCertificate(pem);
  const ca = new X509Certificate(await store.ca());
  const sameKey = spki(cert.publicKey).equals(spki(next.publicKey));
  if (
    !cert.verify(ca.publicKey) ||
    cert.subject !== currentCert.subject ||
    !sameKey
  ) {
    throw new IdentityError(
      'the signing service returned a certificate we did not ask for',
    );
  }
  await store.install(
    next.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    pem,
  );
  return { notAfter: cert.validToDate };
}

/**
 * When the next renewal is due: `intervalMs` after the certificate was issued (so a restart
 * doesn't push it back), but never later than the last quarter of its lifetime, so a lifetime
 * shorter than the interval still renews in time with room for retries.
 */
export function renewalDue(
  cert: { validFrom: number; validTo: number },
  intervalMs: number,
): number {
  const lifetime = cert.validTo - cert.validFrom;
  return Math.min(cert.validFrom + intervalMs, cert.validTo - lifetime / 4);
}

/** The wait before a retry: the backoff, but halfway to expiry if that comes sooner. */
export function retryWait(
  backoffMs: number,
  validTo: number | undefined,
  now: number,
): number {
  if (validTo === undefined || validTo <= now) return backoffMs;
  return Math.min(backoffMs, Math.max(MIN_RETRY_MS, (validTo - now) / 2));
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms).unref(),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/**
 * Renews when due (renewalDue). On failure: one log line, then again after 1, 2, 4 … up to 30
 * minutes, sooner if the certificate would expire first (retryWait). Never logs a key, a
 * certificate or the text of anyone else's error (renewalFailure). Refuses an interval Node's timers can't hold (MAX_TIMER_MS).
 */
export function startRenewal(options: {
  store: IdentityStore;
  requestCertificate: RequestCertificate;
  intervalMs: number;
  log: (entry: Record<string, unknown>) => void;
  timers?: Timers;
  now?: () => number;
}): () => void {
  const { store, requestCertificate, intervalMs, log } = options;
  if (!(intervalMs > 0 && intervalMs <= MAX_TIMER_MS)) {
    throw new Error(
      `the renewal interval must be between 0 and ${MAX_TIMER_MS} ms (about 24.8 days)`,
    );
  }
  const timers = options.timers ?? realTimers;
  const now = options.now ?? Date.now;
  let handle: unknown;
  let stopped = false;
  let retryMs = FIRST_RETRY_MS;
  /** Failed renewals in a row (the retries rule, kind 4: exempt, but loud from the third). */
  let failures = 0;

  const schedule = (ms: number, fn: () => Promise<void>) => {
    if (!stopped)
      handle = timers.set(
        () => void fn(),
        Math.min(MAX_TIMER_MS, Math.max(0, ms)),
      );
  };
  const currentValidity = async () => {
    try {
      const cert = new X509Certificate((await store.current()).certificate);
      return {
        validFrom: cert.validFromDate.getTime(),
        validTo: cert.validToDate.getTime(),
      };
    } catch {
      return undefined;
    }
  };

  const renew = async (): Promise<void> => {
    try {
      const { notAfter } = await renewOnce(store, requestCertificate);
      // An older layout's separate files, now that nothing names them.
      await removeUnused(store);
      retryMs = FIRST_RETRY_MS;
      failures = 0;
      log({ step: 'identity_renewed', notAfter: notAfter.toISOString() });
      const validity = await currentValidity();
      schedule(validity ? renewalDue(validity, intervalMs) - now() : 0, renew);
    } catch (err) {
      const validTo = (await currentValidity())?.validTo;
      const wait = retryWait(retryMs, validTo, now());
      failures += 1;
      log({
        // Finding the way back is exempt from the retries rule: it keeps trying. From
        // the third failure in a row each line also carries the shared retry_limit fields.
        ...(failures >= MAX_TRIES
          ? retryLimitFields({
              what: 'worker_certificate_renewal',
              tries: failures,
              then: 'keeps_trying',
            })
          : {}),
        step: 'identity_renewal_failed',
        code: renewalFailure(err),
        // No readable certificate: say so through expiresAt only.
        expiresAt:
          validTo === undefined ? 'unknown' : new Date(validTo).toISOString(),
        retryInSeconds: Math.round(wait / 1000),
      });
      schedule(wait, renew);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    }
  };

  void (async () => {
    // Anything left from before a crash, then the first renewal when it is due.
    await removeUnused(store);
    const validity = await currentValidity();
    schedule(validity ? renewalDue(validity, intervalMs) - now() : 0, renew);
  })();

  return () => {
    stopped = true;
    timers.clear(handle);
  };
}

/**
 * Removes key files nothing names; never fails. Finding them can fail too (the keys folder is
 * gone), and an unhandled failure there would stop the process.
 */
async function removeUnused(store: IdentityStore): Promise<void> {
  try {
    await store.remove(await store.unused());
  } catch {
    // Tidying only: the next renewal tries again.
  }
}

/** Trims trailing slashes in linear time (the regex `/\/+$/` is quadratic on a run of slashes). */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

/** The signing service over HTTPS, as media-worker (Cloud Run checks the ID token). */
export function httpRequestCertificate(
  signerUrl: string,
  idToken: () => Promise<string>,
  fetcher: typeof fetch = fetch,
): RequestCertificate {
  const url = `${withoutTrailingSlashes(signerUrl)}/v1/certificates`;
  return async (request) => {
    const token = await idToken().catch((err: unknown) => {
      const why =
        err instanceof IdentityError ? err.message : requestFailure(err);
      throw new IdentityError(
        `Google gave no ID token for the signing service (${why})`,
      );
    });
    const res = await fetcher(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(request),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    }).catch((err: unknown) => {
      // `fetch` can quote the address, sign-in part included.
      throw new IdentityError(
        `no answer from the signing service (${requestFailure(err)})`,
      );
    });
    if (res.status === 403) {
      // The service doesn't say why (its log does): expired, cancelled, or not the newest.
      throw new IdentityError(
        "the signing service refused this machine's certificate (403): if the name wasn't cancelled, another copy of it may have renewed first; cancel the name and enrol a new one (docs/runbooks/media.md, Worker identity)",
      );
    }
    if (!res.ok)
      throw new IdentityError(`the signing service answered ${res.status}`);
    const body = (await res.json().catch((err: unknown) => {
      if (err instanceof SyntaxError) return null; // A whole answer that isn't JSON.
      throw new IdentityError(
        `the signing service's answer broke off (${requestFailure(err)})`,
      );
    })) as { certificate?: unknown } | null;
    if (typeof body?.certificate !== 'string') {
      throw new IdentityError(
        'the signing service answered without a certificate',
      );
    }
    return body.certificate;
  };
}
