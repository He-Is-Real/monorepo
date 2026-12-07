/**
 * Enrolment (CWA-4, CWA-23; route WES-2, libs/contracts/openapi/worker-enrol.yaml): a worker machine
 * that names itself and makes its own key (the machine key) asks for its first certificate. It
 * sends its name, the key's public part, the time, and a signature by the machine key over those
 * three, which proves it holds the key. The enrol service gives a certificate only when that name
 * is listed in OpenTofu with exactly that key (`worker_identity.machines`).
 *
 * The proof is a DER ECDSA (SHA-256) signature, sent in standard base64, over the UTF-8 bytes
 *
 *     enrol\n<machine>\n<signedAt>
 *
 * with `signedAt` exactly as sent. Neither a machine name nor an RFC 3339 time holds a line
 * break, so each message reads back one way only. It starts unlike a renewal proof
 * ("heisreal worker certificate renewal v1\n"), so one can never be used as the other.
 *
 * The OpenTofu line holds the key as the base64 of its DER SubjectPublicKeyInfo (the body of its
 * PEM, on one line), so it fits a QR code on the machine's screen (CWA-8q).
 */
import { createPublicKey, type KeyObject, sign, verify } from 'node:crypto';
import { MACHINE_NAME, p256 } from './certificates';

/** How far a machine's clock may be from the service's (WES-2). */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/** An enrolment, as the enrol service receives it. */
export interface EnrolmentRequest {
  machine: string;
  /** The machine key's public part (SPKI PEM). */
  publicKey: string;
  /** RFC 3339, when the machine signed. */
  signedAt: string;
  /** base64 DER ECDSA signature by the machine key over enrolmentProofMessage. */
  proof: string;
}

/** Why an enrolment was refused: logged by the service, never sent back. */
export type EnrolmentRefusal =
  'name_not_listed' | 'key_not_listed' | 'clock_skew' | 'bad_proof';

export class EnrolmentRefused extends Error {
  constructor(readonly reason: EnrolmentRefusal) {
    super(`enrolment refused: ${reason}`);
    this.name = 'EnrolmentRefused';
  }
}

const RFC3339 =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** A P-256 SPKI in PEM is under 200 bytes; its signature under 80. */
const MAX_KEY = 1024;
const MAX_PROOF = 256;
const MAX_TIME = 64;

export function enrolmentProofMessage(
  machine: string,
  signedAt: string,
): Buffer {
  return Buffer.from(`enrol\n${machine}\n${signedAt}`, 'utf8');
}

/** The machine's side: an enrolment signed by its machine key, now. */
export function enrolmentRequest(
  machine: string,
  machineKey: KeyObject,
  now: Date = new Date(),
): EnrolmentRequest {
  const publicKey = createPublicKey(machineKey);
  const signedAt = now.toISOString();
  return {
    machine,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }) as string,
    signedAt,
    proof: sign('sha256', enrolmentProofMessage(machine, signedAt), {
      key: machineKey,
      dsaEncoding: 'der',
    }).toString('base64'),
  };
}

/** A well-formed enrolment, with its key read. */
export interface ParsedEnrolment extends EnrolmentRequest {
  key: KeyObject;
  signedAtTime: number;
}

const text = (value: unknown, max: number, pattern?: RegExp): value is string =>
  typeof value === 'string' &&
  value.length <= max &&
  (pattern === undefined || pattern.test(value));

/** The four fields, if each is a string of the right form; otherwise null. */
function wellFormed(fields: Record<string, unknown>): EnrolmentRequest | null {
  const { machine, publicKey, signedAt, proof } = fields;
  return text(machine, 30, MACHINE_NAME) &&
    text(publicKey, MAX_KEY) &&
    text(signedAt, MAX_TIME, RFC3339) &&
    text(proof, MAX_PROOF, BASE64)
    ? { machine, publicKey, signedAt, proof }
    : null;
}

/**
 * The request's shape (the contract's schema): exactly the four fields, a machine name, an EC
 * P-256 public key, an RFC 3339 time and a base64 signature. Anything else is null (400).
 */
export function parseEnrolment(body: unknown): ParsedEnrolment | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null;
  }
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).sort().join() !== 'machine,proof,publicKey,signedAt')
    return null;
  const request = wellFormed(fields);
  if (!request) return null;
  const { publicKey, signedAt } = request;
  const signedAtTime = Date.parse(signedAt);
  if (Number.isNaN(signedAtTime)) return null;
  let key: KeyObject;
  try {
    key = p256(createPublicKey({ key: publicKey, format: 'pem' }));
  } catch {
    return null;
  }
  return { ...request, key, signedAtTime };
}

/**
 * The enrol service's check, in order: the name is listed, with exactly this key; the time is
 * within five minutes of now; the proof verifies with the key. Throws EnrolmentRefused.
 */
export function checkEnrolment(
  request: ParsedEnrolment,
  listed: ReadonlyMap<string, string>,
  now: Date,
): void {
  const listedKey = listed.get(request.machine);
  if (listedKey === undefined) throw new EnrolmentRefused('name_not_listed');
  if (listedKey !== publicKeyLine(request.key)) {
    throw new EnrolmentRefused('key_not_listed');
  }
  if (Math.abs(now.getTime() - request.signedAtTime) > MAX_CLOCK_SKEW_MS) {
    throw new EnrolmentRefused('clock_skew');
  }
  let ok = false;
  try {
    ok = verify(
      'sha256',
      enrolmentProofMessage(request.machine, request.signedAt),
      { key: request.key, dsaEncoding: 'der' },
      Buffer.from(request.proof, 'base64'),
    );
  } catch {
    ok = false;
  }
  if (!ok) throw new EnrolmentRefused('bad_proof');
}

/** The key as OpenTofu lists it: base64 of its DER SubjectPublicKeyInfo, one line. */
export function publicKeyLine(key: KeyObject): string {
  return (key.export({ type: 'spki', format: 'der' }) as Buffer).toString(
    'base64',
  );
}

/** A listed key (publicKeyLine) back as a P-256 key, or throws. */
export function keyFromLine(line: string): KeyObject {
  if (!BASE64.test(line)) throw new Error('not base64');
  const key = p256(
    createPublicKey({
      key: Buffer.from(line, 'base64'),
      format: 'der',
      type: 'spki',
    }),
  );
  if (publicKeyLine(key) !== line) throw new Error('not in canonical form');
  return key;
}

/**
 * What a person matches by eye (CWA-8q): the first 32 hex digits (128 bits) of the key's
 * SHA-256 (newest.ts keySha256), in groups of four. The machine's screen and
 * tools/scripts/worker-pending.sh both show it this way.
 */
export function displayFingerprint(keySha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(keySha256)) throw new Error('not a SHA-256');
  return keySha256.slice(0, 32).replace(/(.{4})(?=.)/g, '$1 ');
}

/** The one OpenTofu line that admits this machine (CWA-23): a `worker_identity.machines` entry. */
export function openTofuLine(machine: string, key: KeyObject): string {
  return `"${machine}" = { public_key = "${publicKeyLine(key)}" }`;
}
