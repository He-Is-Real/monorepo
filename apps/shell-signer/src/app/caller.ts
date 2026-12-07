/**
 * Who is asking: the email in the Google ID token the caller sent. Cloud Run checks that token
 * (signature, expiry, audience, run.invoker on this service) before the request reaches us, then
 * passes it on with the signature replaced by `SIGNATURE_REMOVED_BY_GOOGLE`, so the claims can
 * be read but the token can't be used again. A token that still has a signature is one Cloud
 * Run did not check (a local run): it is verified with Google's keys here instead.
 */
import { OAuth2Client } from 'google-auth-library';

const REMOVED = 'SIGNATURE_REMOVED_BY_GOOGLE';

/** Verifies a whole Google ID token and returns its claims; throws if it doesn't verify. */
export type IdTokenVerifier = (
  token: string,
) => Promise<Record<string, unknown>>;

export const googleVerifier = (): IdTokenVerifier => {
  const client = new OAuth2Client();
  return async (idToken) => {
    const ticket = await client.verifyIdToken({ idToken });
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
 * The caller's verified Google email, lower case, or null when there is none: no bearer token, a
 * malformed one, no email, or an email Google hasn't verified.
 */
export async function callerEmail(
  headers: {
    authorization?: string;
    'x-serverless-authorization'?: string | string[];
  },
  verify: IdTokenVerifier,
): Promise<string | null> {
  const serverless = headers['x-serverless-authorization'];
  if (Array.isArray(serverless)) return null;
  const authorization = serverless ?? headers.authorization;
  const match =
    /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(
      authorization ?? '',
    );
  if (!match) return null;
  const [, header, payload, signature] = match as unknown as [
    string,
    string,
    string,
    string,
  ];
  let claims: Record<string, unknown> | null;
  if (signature === REMOVED) {
    claims = claimsOf(payload);
  } else {
    try {
      claims = await verify(`${header}.${payload}.${signature}`);
    } catch {
      return null;
    }
  }
  if (!claims || claims['email_verified'] !== true) return null;
  const email = claims['email'];
  return typeof email === 'string' && email.includes('@')
    ? email.toLowerCase()
    : null;
}
