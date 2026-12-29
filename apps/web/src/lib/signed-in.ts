import { createHash } from 'node:crypto';
import { clerkPublishableKey } from '@/lib/config';

/**
 * Whether the visitor looks signed in, for `user.signed_in` on the website's page events (LGG-1 A,
 * Joel 2 Dec 2026; DASH-3's flag). The one named exception to "web's server never reads cookies"
 * (D32): this file, and only Clerk's `__client_uat` cookie and its suffixed copy, by name. The
 * value is looked at here and never logged, stored or forwarded; no other cookie is read, the
 * session cookie included (lint: apps/web/eslint.config.mjs, `CLIENT_UAT_ONLY`). The header asks
 * the same question, for the empty room it holds on phones (signed-in-hint.ts).
 *
 * `__client_uat` holds no token: the second Clerk last changed the sign-in, or `0` when signed out
 * (clerk-js `clientUat.ts`; the meaning of 0 is in Clerk's code, not its docs). Clerk sets a copy
 * named `__client_uat_<suffix>` beside it, the suffix made from the publishable key (below).
 *
 * A hint, not a fact: a session that ended while the browser was closed still says signed in until
 * Clerk's script next runs, and anyone can send a made-up cookie. So the count runs slightly high
 * and must never decide access.
 */

/**
 * Signed in when either copy holds a sign-in time: whole seconds, digits only, not starting with
 * 0, at most 16 digits. Anything else is not signed in: absent, `0`, empty, and junk (letters,
 * signs, spaces, decimals, leading zeros, a longer number). Junk counts as signed out so a broken
 * or made-up cookie can't add to the signed-in count; any one copy with a time is enough.
 */
export function signedInFromClientUat(
  values: readonly (string | undefined)[],
): boolean {
  return values.some((v) => v !== undefined && SIGN_IN_TIME.test(v));
}

const SIGN_IN_TIME = /^[1-9][0-9]{0,15}$/;

/**
 * Clerk's suffix for a publishable key: the first 8 characters of the URL-safe base64 SHA-1 of the
 * key (@clerk/shared `getCookieSuffix`). Undefined with no key.
 */
export function clientUatSuffix(
  publishableKey: string | undefined,
): string | undefined {
  if (!publishableKey) return undefined;
  return createHash('sha1')
    .update(publishableKey)
    .digest('base64url')
    .slice(0, 8);
}

/** The request's `__client_uat` cookies, by their two names only. */
interface ClientUatCookies {
  cookies: { get(name: string): { value: string } | undefined };
}

/**
 * `user.signed_in` for this request: reads `__client_uat` and `__client_uat_<suffix>` (the suffix
 * of this site's publishable key), nothing else. Signed out when neither is set or the site has no
 * Clerk key.
 */
export function signedIn(request: ClientUatCookies): boolean {
  const suffix = suffixOfThisSite();
  return signedInFromClientUat([
    request.cookies.get('__client_uat')?.value,
    suffix ? request.cookies.get(`__client_uat_${suffix}`)?.value : undefined,
  ]);
}

/** The suffix, worked out once per key (the key is fixed for a copy's life). */
let cached: { key: string | undefined; suffix: string | undefined } | undefined;
function suffixOfThisSite(): string | undefined {
  let key: string | undefined;
  try {
    key = clerkPublishableKey();
  } catch {
    // A malformed key: the site shows no sign-in, and the unsuffixed name still counts.
    key = undefined;
  }
  if (!cached || cached.key !== key)
    cached = { key, suffix: clientUatSuffix(key) };
  return cached.suffix;
}
