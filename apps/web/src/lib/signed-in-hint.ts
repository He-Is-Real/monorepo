import { cookies } from 'next/headers';
import { signedIn } from '@/lib/signed-in';

/**
 * Whether this request's visitor looks signed in, so the header can hold the right room until the
 * browser knows (components/nav/header-end.tsx). The same look at Clerk's `__client_uat` as the
 * proxy's `user.signed_in` (signed-in.ts), with the same limits: a guess anyone can fake, never
 * proof of who is looking, and never used for what a page shows or allows. All it changes in the
 * page is which empty room is held. Lint lets this one file ask Next for the request's cookies,
 * and only to hand them to `signedIn`, which reads that cookie's two names and no other.
 */
export async function looksSignedIn(): Promise<boolean> {
  return signedIn({ cookies: await cookies() });
}
