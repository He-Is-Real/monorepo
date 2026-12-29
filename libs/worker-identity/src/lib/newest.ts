/**
 * "Newest only" (Joel, 2026-11-09, worker-and-gcloud-sign-in.html): the signing service
 * renews a machine's certificate only if it is the newest one issued for that machine. The newest
 * one's serial and expiry (and, below, the certificate itself) are one small JSON object per machine in a private London Cloud Storage
 * bucket (infra/terraform/modules/gcp/worker_identity.tf); not a database. A copied certificate
 * and key can't keep a second line of renewals going: whichever copy renews first makes the other
 * one stale, and its next renewal is refused.
 * Why this and not a key bound to the machine's hardware: church machines have no security chip
 * (TPM), so nothing on the machine can stop a key being copied.
 *
 * Writes carry the generation that was read (ifGenerationMatch), so two renewals of the same
 * certificate can't both win.
 *
 * A lost reply (Joel, 2026-11-09): the record also holds the newest certificate itself
 * (public), the SHA-256 of the key it was issued for, and the serial of the certificate it
 * replaced. A worker whose reply was lost still holds that previous certificate and asks again
 * with the same new key (it saved the key first); it gets the recorded certificate back,
 * unchanged (replayFor). Nothing is signed and the record stays as it is, so a replay can't
 * extend a lifetime or start a second line of renewals; any other key is still refused. Plain REST, like kms.ts: the caller passes its own access token
 * (cert-signer's account on Cloud Run; a developer's gcloud login for enrol).
 */
import { createHash, type KeyObject, X509Certificate } from 'node:crypto';
import { MACHINE_NAME } from './certificates';

/** The newest certificate issued for a machine. */
export interface NewestCertificate {
  /** Upper-case hex, as X509Certificate.serialNumber gives it. */
  serial: string;
  /** ISO 8601. */
  notAfter: string;
  /**
   * SHA-256 (lower-case hex) of the public key (SPKI DER) the certificate was issued for, and the
   * certificate itself (PEM).
   */
  keySha256: string;
  certificate: string;
  /** The serial of the certificate this one replaced by renewal; absent after an enrol. */
  previousSerial?: string;
  /**
   * The `signedAt` of the last enrolment the enrol service accepted for this machine (RFC 3339),
   * kept by every renewal: a proof not signed later is a replay (enrolment.ts). Absent for a
   * machine enrolled by hand.
   */
  enrolledAt?: string;
}

export interface NewestRecord extends NewestCertificate {
  /** Cloud Storage's object generation: what a conditional write must still find. */
  generation: string;
}

export interface NewestRecords {
  /** The machine's record, or null if it has none (never enrolled). */
  read(machine: string): Promise<NewestRecord | null>;
  /**
   * Writes the machine's record. With `ifGeneration`, only if the record is still that
   * generation; returns false if someone else wrote first. Without it, unconditionally (enrol).
   */
  write(
    machine: string,
    newest: NewestCertificate,
    ifGeneration?: string,
  ): Promise<boolean>;
}

export const BUCKET_NAME = /^[a-z0-9][a-z0-9_-]{1,61}[a-z0-9]$/;

const STORAGE = 'https://storage.googleapis.com';
const TIMEOUT_MS = 15_000;
const SERIAL = /^[0-9A-F]{2,40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const PEM_CERTIFICATE =
  /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/;

const serialOf = (cert: X509Certificate) => cert.serialNumber.toUpperCase();

export const keySha256 = (key: KeyObject): string =>
  createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');

/**
 * The record for `cert`; `replaced` is the certificate a renewal replaced (none for enrol), and
 * `enrolledAt` the last accepted enrolment's time, carried from record to record.
 */
export function newestOf(
  cert: X509Certificate,
  replaced?: X509Certificate,
  enrolledAt?: string,
): NewestCertificate {
  return {
    serial: serialOf(cert),
    notAfter: cert.validToDate.toISOString(),
    keySha256: keySha256(cert.publicKey),
    certificate: cert.toString(),
    ...(replaced ? { previousSerial: serialOf(replaced) } : {}),
    ...(enrolledAt === undefined ? {} : { enrolledAt }),
  };
}

/** Is `cert` the machine's newest certificate? */
export function isNewest(
  cert: X509Certificate,
  record: NewestCertificate | null,
): boolean {
  return record !== null && record.serial === serialOf(cert);
}

/**
 * The recorded newest certificate, if this request is a retry of the renewal that made it: the
 * caller proved `current`, the certificate that renewal replaced, and asks for the same key the
 * newest one was issued for. Otherwise null (refuse as "not the newest").
 */
export function replayFor(
  record: NewestCertificate | null,
  current: X509Certificate,
  publicKey: KeyObject,
): { certificate: string; notAfter: Date } | null {
  if (
    !record ||
    record.previousSerial !== serialOf(current) ||
    record.keySha256 !== keySha256(publicKey)
  ) {
    return null;
  }
  // The bucket is ours alone, but check the stored certificate matches its record anyway.
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(record.certificate);
  } catch {
    return null;
  }
  if (
    serialOf(cert) !== record.serial ||
    keySha256(cert.publicKey) !== record.keySha256
  ) {
    return null;
  }
  return { certificate: record.certificate, notAfter: cert.validToDate };
}

const TIME = /^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})$/;

/** A stored record, checked field by field; null if anything is malformed. */
function recordOf(
  body: Record<string, unknown>,
  generation: string,
): NewestRecord | null {
  const { serial, notAfter, keySha256, certificate } = body;
  if (
    !/^[0-9]+$/.test(generation) ||
    typeof serial !== 'string' ||
    !SERIAL.test(serial) ||
    typeof notAfter !== 'string' ||
    typeof keySha256 !== 'string' ||
    !SHA256.test(keySha256) ||
    typeof certificate !== 'string' ||
    !PEM_CERTIFICATE.test(certificate)
  ) {
    return null;
  }
  const optional: [keyof NewestCertificate, RegExp][] = [
    ['previousSerial', SERIAL],
    ['enrolledAt', TIME],
  ];
  const record: NewestRecord = {
    serial,
    notAfter,
    keySha256,
    certificate,
    generation,
  };
  for (const [field, pattern] of optional) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !pattern.test(value)) return null;
    record[field] = value;
  }
  return record;
}

function objectName(machine: string): string {
  if (!MACHINE_NAME.test(machine)) throw new Error('not a machine name');
  return `machines/${machine}.json`;
}

/** The records in a Cloud Storage bucket. */
export function gcsNewestRecords(
  bucket: string,
  accessToken: () => Promise<string>,
  fetcher: typeof fetch = fetch,
): NewestRecords {
  if (!BUCKET_NAME.test(bucket)) throw new Error('not a bucket name');
  const request = async (url: string, init: RequestInit = {}) =>
    fetcher(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        ...init.headers,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  return {
    async read(machine) {
      const name = encodeURIComponent(objectName(machine));
      const res = await request(
        `${STORAGE}/storage/v1/b/${bucket}/o/${name}?alt=media`,
      );
      if (res.status === 404) return null;
      // Only the status: Google's error text can name the caller's account.
      if (!res.ok) throw new Error(`Cloud Storage answered ${res.status}`);
      const generation = res.headers.get('x-goog-generation') ?? '';
      const body = (await res.json()) as Record<string, unknown>;
      const record = recordOf(body, generation);
      if (!record) throw new Error('the machine record is malformed');
      return record;
    },

    async write(machine, newest, ifGeneration) {
      const query = new URLSearchParams({
        uploadType: 'media',
        name: objectName(machine),
      });
      if (ifGeneration !== undefined) {
        query.set('ifGenerationMatch', ifGeneration);
      }
      const res = await request(
        `${STORAGE}/upload/storage/v1/b/${bucket}/o?${query}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serial: newest.serial,
            notAfter: newest.notAfter,
            keySha256: newest.keySha256,
            certificate: newest.certificate,
            previousSerial: newest.previousSerial,
            enrolledAt: newest.enrolledAt,
          }),
        },
      );
      if (res.status === 412) return false;
      if (!res.ok) throw new Error(`Cloud Storage answered ${res.status}`);
      return true;
    },
  };
}
