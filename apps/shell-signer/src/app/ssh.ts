/**
 * OpenSSH user certificates (PROTOCOL.certkeys in OpenSSH's sources), written by hand: the
 * signature comes from Cloud KMS, so no SSH library can hold the key. Only what WES-3 needs:
 * an Ed25519 key in, an `ssh-ed25519-cert-v01@openssh.com` certificate out, signed by an EC
 * P-256 authority (`ecdsa-sha2-nistp256`, SHA-256), the shell-ca KMS key.
 */
import { type KeyObject, randomBytes, verify } from 'node:crypto';

const ED25519 = 'ssh-ed25519';
const ED25519_CERT = 'ssh-ed25519-cert-v01@openssh.com';
const ECDSA_P256 = 'ecdsa-sha2-nistp256';
const SSH2_CERT_TYPE_USER = 1;

/** The request's key: `ssh-ed25519 AAAA… [comment]`; at most this long (a comment included). */
export const MAX_PUBLIC_KEY_LENGTH = 1024;

/** Thrown for a public key that is not one Ed25519 key in OpenSSH's one-line form. */
export class BadPublicKey extends Error {}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function u64(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(n);
  return b;
}

function str(data: Buffer | string): Buffer {
  const b = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return Buffer.concat([u32(b.length), b]);
}

/** An SSH mpint: big-endian, no leading zero bytes, a 0x00 in front when the top bit is set. */
function mpint(unsigned: Buffer): Buffer {
  let i = 0;
  while (i < unsigned.length && unsigned[i] === 0) i++;
  let b = unsigned.subarray(i);
  if (b.length && (b[0] as number) & 0x80) b = Buffer.concat([Buffer.of(0), b]);
  return str(b);
}

/** Reads SSH wire strings one after another; throws BadPublicKey past the end. */
class Reader {
  private at = 0;
  constructor(private readonly data: Buffer) {}
  string(): Buffer {
    if (this.at + 4 > this.data.length) throw new BadPublicKey('short key');
    const n = this.data.readUInt32BE(this.at);
    const end = this.at + 4 + n;
    if (end > this.data.length) throw new BadPublicKey('short key');
    const out = this.data.subarray(this.at + 4, end);
    this.at = end;
    return out;
  }
  done(): boolean {
    return this.at === this.data.length;
  }
}

/** The 32 bytes of an Ed25519 key from its one-line OpenSSH form. Nothing else is accepted. */
export function parseEd25519PublicKey(line: string): Buffer {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 2 || parts[0] !== ED25519) {
    throw new BadPublicKey('not an ssh-ed25519 key');
  }
  const b64 = parts[1] as string;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new BadPublicKey('not base64');
  const blob = Buffer.from(b64, 'base64');
  const reader = new Reader(blob);
  if (reader.string().toString('latin1') !== ED25519) {
    throw new BadPublicKey('blob is not ssh-ed25519');
  }
  const key = reader.string();
  if (key.length !== 32 || !reader.done()) {
    throw new BadPublicKey('not a 32-byte key');
  }
  return Buffer.from(key);
}

/** The authority's key as SSH writes it: `ecdsa-sha2-nistp256`, `nistp256`, the point. */
export function ecdsaP256Blob(publicKey: KeyObject): Buffer {
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
    throw new Error('the authority key is not EC P-256');
  }
  const point = Buffer.concat([
    Buffer.of(4),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
  return Buffer.concat([str(ECDSA_P256), str('nistp256'), str(point)]);
}

/** The authority's public key as one line for sshd's TrustedUserCAKeys. */
export function authorityLine(publicKey: KeyObject, comment: string): string {
  return `${ECDSA_P256} ${ecdsaP256Blob(publicKey).toString('base64')} ${comment}`;
}

/** A DER ECDSA signature (what Cloud KMS returns) as SSH's (mpint r, mpint s). */
export function sshEcdsaSignature(der: Buffer): Buffer {
  // SEQUENCE { INTEGER r, INTEGER s }; P-256 keeps every length in one byte.
  const fail = () => new Error('not a DER ECDSA signature');
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw fail();
  let at = 2;
  const integer = () => {
    if (der[at] !== 0x02) throw fail();
    const n = der[at + 1] as number;
    const out = der.subarray(at + 2, at + 2 + n);
    if (out.length !== n) throw fail();
    at += 2 + n;
    return out;
  };
  const r = integer();
  const s = integer();
  if (at !== der.length) throw fail();
  return Buffer.concat([
    str(ECDSA_P256),
    str(Buffer.concat([mpint(r), mpint(s)])),
  ]);
}

export interface UserCertificateRequest {
  /** The developer's throwaway Ed25519 key (32 bytes). */
  publicKey: Buffer;
  serial: bigint;
  /** Who: the caller's Google email. sshd logs it with the serial at each login. */
  keyId: string;
  principals: readonly string[];
  validAfter: Date;
  validBefore: Date;
  /** Extensions granted, by name (no data); `permit-pty` for a shell. */
  extensions: readonly string[];
  /** The authority's public key (EC P-256). */
  authority: KeyObject;
}

/** Signs SHA-256(data) with the authority and returns the DER signature (Cloud KMS, or a test key). */
export type DerSigner = (data: Buffer) => Promise<Buffer>;

const seconds = (d: Date) => BigInt(Math.floor(d.getTime() / 1000));

/**
 * The certificate as one OpenSSH line (`ssh-ed25519-cert-v01@openssh.com AAAA…`). No critical
 * options: the source address isn't known (every login arrives from cloudflared on the machine).
 */
export async function signUserCertificate(
  req: UserCertificateRequest,
  sign: DerSigner,
): Promise<string> {
  if (req.publicKey.length !== 32) throw new Error('not an Ed25519 key');
  const extensions = [...new Set(req.extensions)].sort();
  const body = Buffer.concat([
    str(ED25519_CERT),
    str(randomBytes(32)), // nonce
    str(req.publicKey),
    u64(req.serial),
    u32(SSH2_CERT_TYPE_USER),
    str(req.keyId),
    str(Buffer.concat(req.principals.map((p) => str(p)))),
    u64(seconds(req.validAfter)),
    u64(seconds(req.validBefore)),
    str(Buffer.alloc(0)), // critical options
    str(
      Buffer.concat(extensions.flatMap((e) => [str(e), str(Buffer.alloc(0))])),
    ),
    str(Buffer.alloc(0)), // reserved
    str(ecdsaP256Blob(req.authority)),
  ]);
  // Cloud KMS is sent no checksum, so the signature is checked against shell-ca's public key
  // before it goes out: a wrong one fails here rather than handing out a certificate no machine
  // accepts.
  const der = await sign(body);
  if (!verify('sha256', body, req.authority, der)) {
    throw new Error('the signature does not match the authority key');
  }
  const signature = sshEcdsaSignature(der);
  return `${ED25519_CERT} ${Buffer.concat([body, str(signature)]).toString('base64')}`;
}
