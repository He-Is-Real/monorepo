import { X509Certificate } from 'node:crypto';
import { timedFetch } from '@heisreal/logging/event';
import {
  BUCKET_NAME,
  gcsNewestRecords,
  KMS_KEY_VERSION,
  keyFromLine,
  kmsSigner,
  MACHINE_NAME,
  MAX_LIFETIME_HOURS,
  type NewestRecords,
  type Signer,
} from '@heisreal/worker-identity';

/** The enrol service's settings, all from OpenTofu (infra/terraform/modules/gcp/worker_identity.tf). */
export interface EnrolConfig {
  /** Our authority's certificate: the issuer of every certificate this service signs. */
  ca: X509Certificate;
  /** Machine name → its machine key as listed (base64 DER SubjectPublicKeyInfo). */
  machines: ReadonlyMap<string, string>;
  /** How long a certificate is valid (24 hours; CWA-8b). */
  lifetimeHours: number;
  /** How often the machine renews through cert-signer (6 hours; CWA-8b). */
  renewEveryHours: number;
  /** Which environment's machines this service enrols: told to the machine (CWA-24). */
  environment: 'dev' | 'prod';
  /** The authority's Cloud KMS key version. */
  kmsKeyVersion: string;
  /** The private bucket holding each machine's newest certificate (shared with cert-signer). */
  recordsBucket: string;
}

export const ENROL_CONFIG = Symbol('ENROL_CONFIG');
export const SIGNER = Symbol('SIGNER');
export const NEWEST = Symbol('NEWEST');

/**
 * The service's two outside calls, each timed in the request's wide event (writing-logs, "Time
 * every outside call"): signing with the authority's KMS key as `external.kms`, and reading and
 * writing each machine's newest certificate in the records bucket as `external.gcs`.
 */
export function outsideCalls(
  config: Pick<EnrolConfig, 'kmsKeyVersion' | 'recordsBucket'>,
  accessToken: () => Promise<string>,
  fetcher: typeof fetch = fetch,
): { signer: Signer; newest: NewestRecords } {
  return {
    signer: kmsSigner(
      config.kmsKeyVersion,
      accessToken,
      timedFetch('kms', fetcher),
    ),
    newest: gcsNewestRecords(
      config.recordsBucket,
      accessToken,
      timedFetch('gcs', fetcher),
    ),
  };
}

function env(source: NodeJS.ProcessEnv, name: string): string {
  const value = source[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
}

function hours(source: NodeJS.ProcessEnv, name: string): number {
  const value = Number(env(source, name));
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIFETIME_HOURS) {
    throw new Error(`${name} is out of range`);
  }
  return value;
}

/**
 * ENROL_MACHINES: a JSON object, machine name → listed key. Empty (`{}`) is a real setting: no
 * machine may enrol by itself, so everyone is refused. Absent is a broken deployment.
 */
function machines(source: NodeJS.ProcessEnv): Map<string, string> {
  const raw = source['ENROL_MACHINES'];
  if (raw === undefined) throw new Error('ENROL_MACHINES is missing');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('ENROL_MACHINES is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('ENROL_MACHINES is not an object');
  }
  const result = new Map<string, string>();
  for (const [machine, key] of Object.entries(parsed)) {
    if (!MACHINE_NAME.test(machine)) {
      throw new Error('ENROL_MACHINES holds a malformed name');
    }
    try {
      keyFromLine(String(key));
    } catch {
      throw new Error('ENROL_MACHINES holds a malformed key');
    }
    result.set(machine, String(key));
  }
  return result;
}

/** Reads and checks the settings; a bad one stops the service at start-up. */
export function enrolConfig(
  source: NodeJS.ProcessEnv = process.env,
): EnrolConfig {
  const ca = new X509Certificate(env(source, 'CA_CERTIFICATE'));
  if (!ca.ca) throw new Error('CA_CERTIFICATE is not a CA certificate');
  const environment = env(source, 'ENVIRONMENT');
  if (environment !== 'dev' && environment !== 'prod') {
    throw new Error('ENVIRONMENT is neither dev nor prod');
  }
  const kmsKeyVersion = env(source, 'KMS_KEY_VERSION');
  if (!KMS_KEY_VERSION.test(kmsKeyVersion)) {
    throw new Error('KMS_KEY_VERSION is malformed');
  }
  const recordsBucket = env(source, 'CERTIFICATE_RECORDS_BUCKET');
  if (!BUCKET_NAME.test(recordsBucket)) {
    throw new Error('CERTIFICATE_RECORDS_BUCKET is malformed');
  }
  return {
    ca,
    machines: machines(source),
    lifetimeHours: hours(source, 'CERTIFICATE_LIFETIME_HOURS'),
    renewEveryHours: hours(source, 'RENEW_EVERY_HOURS'),
    environment,
    kmsKeyVersion,
    recordsBucket,
  };
}
