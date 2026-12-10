/**
 * Who is asking: the email in the Google ID token the caller sent. On Cloud Run, Cloud Run checks
 * that token (signature, expiry, audience, run.invoker on this service) before the request
 * reaches us, then passes it on with the signature replaced by `SIGNATURE_REMOVED_BY_GOOGLE`, so
 * the claims can be read but the token can't be used again (how the header around it is written
 * is not documented: see JWT). That form is trusted only on Cloud Run
 * (`K_SERVICE` set): anywhere else anyone could write it. A token that still has a signature is
 * one Cloud Run did not check (a local run): it is verified here with Google's keys and the
 * expected audience.
 */
import { OAuth2Client } from 'google-auth-library';

const REMOVED = 'SIGNATURE_REMOVED_BY_GOOGLE';

/**
 * The audience of `gcloud auth print-identity-token` for a person signed in to gcloud: gcloud's
 * own OAuth client id (tools/scripts/worker-shell.sh sends that token).
 */
export const GCLOUD_AUDIENCE = '32555940559.apps.googleusercontent.com';

/** Verifies a whole Google ID token and returns its claims; throws if it doesn't verify. */
export type IdTokenVerifier = (
  token: string,
) => Promise<Record<string, unknown>>;

export const googleVerifier = (
  audience: string | string[] = GCLOUD_AUDIENCE,
  client = new OAuth2Client(),
): IdTokenVerifier => {
  return async (idToken) => {
    const ticket = await client.verifyIdToken({ idToken, audience });
    return (ticket.getPayload() ?? {}) as Record<string, unknown>;
  };
};

function claimsOf(payload: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Why a caller was refused, in our own words (written as `error.message`; never what they sent).
 */
export type Refusal =
  | 'no identity token'
  | 'identity token is not a JWT'
  | 'X-Serverless-Authorization is malformed'
  | 'signature removed, but not running on Cloud Run'
  | 'signature removed, but no Bearer scheme'
  | 'identity token does not verify'
  | 'no verified Google email';

/**
 * The token, with or without a `Bearer` scheme: the scheme in any case, then one or more spaces
 * (RFC 7235), or a bare three-part JWT. The caller sends `Bearer <token>`; what Cloud Run passes
 * on after removing the signature is documented only as far as the signature (dev, 2026-12-10:
 * every request refused while this pinned `Bearer ` exactly). Still strict: no tab or line
 * break, no other scheme, three base64url segments. A bare JWT counts only with a signature
 * that verifies: a token without its signature is trusted only in the `Bearer` form (see
 * identify), so a scheme-less one Cloud Run might pass through unchecked can never name the
 * caller.
 */
const JWT = /^([Bb][Ee][Aa][Rr][Ee][Rr] +)?([\w-]+)\.([\w-]+)\.([\w-]+)$/;

type Headers = {
  authorization?: string;
  'x-serverless-authorization'?: string | string[];
};

const SCHEMES = new Set(['bearer', 'basic']);
const capped = (n: number, max: number) => (n > max ? `${max}+` : String(n));
function lengthBucket(n: number): string {
  if (n === 0) return '0';
  if (n < 500) return '1-499';
  if (n < 1000) return '500-999';
  if (n < 2000) return '1000-1999';
  return n < 4000 ? '2000-3999' : '4000+';
}

/**
 * The identity header's shape, for the refusal log: fixed words and counts only, never the
 * token, any part of it, the email or any other text the caller sent. Which header came, its
 * scheme (one of a short list, else `other`; `none` when nothing precedes the token), the
 * spaces and tabs after the scheme, the token's dot-separated segments, whether the last is
 * Cloud Run's marker, and the token's length band.
 */
export function headerShape(headers: Headers): string {
  const serverless = headers['x-serverless-authorization'];
  const present = whichHeader(serverless, headers.authorization);
  if (Array.isArray(serverless)) return `header=${present} repeated=yes`;
  const value = serverless ?? headers.authorization;
  if (value === undefined) return `header=${present}`;
  return `header=${present} ${valueShape(value)}`;
}

function whichHeader(serverless: unknown, authorization: unknown): string {
  if (serverless !== undefined && authorization !== undefined) return 'both';
  if (serverless !== undefined) return 'x-serverless-authorization';
  return authorization !== undefined ? 'authorization' : 'neither';
}

function valueShape(value: string): string {
  const [, first = '', gap = '', rest = ''] =
    /^([^ \t]*)([ \t]*)(.*)$/s.exec(value) ?? [];
  // One word alone is the token (no scheme); a word and a gap is a scheme and the token.
  const hasScheme = gap !== '' && rest !== '';
  const token = hasScheme ? rest : value.trim();
  const word = first.toLowerCase();
  const scheme = !hasScheme ? 'none' : SCHEMES.has(word) ? word : 'other';
  const segments = token === '' ? [] : token.split('.');
  return [
    `scheme=${scheme}`,
    `spaces=${capped(gap.split(' ').length - 1, 4)}`,
    `tab=${gap.includes('\t') ? 'yes' : 'no'}`,
    `segments=${capped(segments.length, 9)}`,
    `signature_removed=${segments.at(-1) === REMOVED ? 'yes' : 'no'}`,
    `length=${lengthBucket(token.length)}`,
  ].join(' ');
}

/**
 * Who called: the verified Google email, lower case, or why there is none; with the header's
 * shape either way. The header Cloud Run checked decides: `X-Serverless-Authorization` when sent
 * (then `Authorization` is the caller's own and never read), else `Authorization`.
 */
export async function callerIdentity(
  headers: Headers,
  verify: IdTokenVerifier,
  onCloudRun: boolean,
): Promise<({ email: string } | { refused: Refusal }) & { shape: string }> {
  const shape = headerShape(headers);
  const result = await identify(headers, verify, onCloudRun);
  return { ...result, shape };
}

async function identify(
  headers: Headers,
  verify: IdTokenVerifier,
  onCloudRun: boolean,
): Promise<{ email: string } | { refused: Refusal }> {
  const serverless = headers['x-serverless-authorization'];
  // When sent, it is the header Cloud Run checked: malformed means refused, never a fall back to
  // Authorization (the caller's own, unchecked).
  if (serverless !== undefined) {
    const match = typeof serverless === 'string' && JWT.exec(serverless);
    if (!match) return { refused: 'X-Serverless-Authorization is malformed' };
    return claimsFrom(match, verify, onCloudRun);
  }
  if (!headers.authorization) return { refused: 'no identity token' };
  const match = JWT.exec(headers.authorization);
  if (!match) return { refused: 'identity token is not a JWT' };
  return claimsFrom(match, verify, onCloudRun);
}

async function claimsFrom(
  match: RegExpExecArray,
  verify: IdTokenVerifier,
  onCloudRun: boolean,
): Promise<{ email: string } | { refused: Refusal }> {
  const [, scheme, header, payload, signature] = match as unknown as [
    string,
    string | undefined,
    string,
    string,
    string,
  ];
  let claims: Record<string, unknown> | null;
  if (signature === REMOVED) {
    if (!onCloudRun)
      return { refused: 'signature removed, but not running on Cloud Run' };
    if (!scheme) return { refused: 'signature removed, but no Bearer scheme' };
    claims = claimsOf(payload);
  } else {
    try {
      claims = await verify(`${header}.${payload}.${signature}`);
    } catch {
      return { refused: 'identity token does not verify' };
    }
  }
  const email = claims?.['email'];
  if (
    claims?.['email_verified'] !== true ||
    typeof email !== 'string' ||
    !email.includes('@')
  ) {
    return { refused: 'no verified Google email' };
  }
  return { email: email.toLowerCase() };
}
