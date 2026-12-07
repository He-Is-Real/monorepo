/**
 * Who is asking: the email in the Google ID token the caller sent. On Cloud Run, Cloud Run checks
 * that token (signature, expiry, audience, run.invoker on this service) before the request
 * reaches us, then passes it on with the signature replaced by `SIGNATURE_REMOVED_BY_GOOGLE`, so
 * the claims can be read but the token can't be used again. That form is trusted only on Cloud Run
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
 * The caller's verified Google email, lower case, or null when there is none: no bearer token, a
 * malformed one, no email, or an email Google hasn't verified.
 */
export async function callerEmail(
  headers: {
    authorization?: string;
    'x-serverless-authorization'?: string | string[];
  },
  verify: IdTokenVerifier,
  onCloudRun: boolean,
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
    if (!onCloudRun) return null;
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
