'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { apiUser, type GetToken, NotSignedIn } from '@/lib/api-user';

/**
 * Who is looking, for the personal parts of pages outside the header (hearts, "Favourites only";
 * filled in by the browser). The header's account control (site-header.tsx) reads the site's Clerk session and
 * publishes the person's state here, as the e2e fixtures do in Clerk's place, and the rest of
 * the page reads it. Browser only: web's
 * server never knows, so every page renders the same and these parts fill in afterwards.
 *
 * - `unknown`: nothing has said yet (the page is loading, Clerk is loading, or the site has no
 *   sign-in).
 * - `signed-out`.
 * - `signed-in`: `userId` (Clerk's), Clerk's `getToken` and api-user's address, for api-user.ts.
 *   Without an address (`API_USER_URL` unset) nobody counts as signed in here.
 */
export type PersonalSession =
  | { status: 'unknown' | 'signed-out' }
  | {
      status: 'signed-in';
      userId: string;
      apiUserUrl: string;
      getToken: GetToken;
    };

const UNKNOWN: PersonalSession = { status: 'unknown' };
let current: PersonalSession = UNKNOWN;
/** The header's newest `getToken`: it gives another one each time it is drawn. */
let newestGetToken: GetToken = async () => null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function publish(next: PersonalSession) {
  if (next.status === 'signed-in') newestGetToken = next.getToken;
  const same =
    next.status === current.status &&
    (next.status !== 'signed-in' ||
      (current.status === 'signed-in' &&
        next.userId === current.userId &&
        next.apiUserUrl === current.apiUserUrl));
  // One person keeps one session, and one getToken, however often the header is drawn: a page that
  // makes its client from it would start again with each new one.
  if (same) return;
  current =
    next.status === 'signed-in'
      ? { ...next, getToken: () => newestGetToken() }
      : next;
  for (const listener of listeners) listener();
}

/** The current state, for code outside React (the favourites store). */
export const personalSession = (): PersonalSession => current;
export const onPersonalSession = subscribe;

/**
 * The header's account control says who is signed in (`userId` null = signed out, undefined =
 * Clerk is still loading). Called by account-control.tsx only.
 */
export function usePublishPersonalSession(
  userId: string | null | undefined,
  apiUserUrl: string | undefined,
  getToken: GetToken,
): void {
  useEffect(() => {
    if (userId === undefined) return;
    const next: PersonalSession =
      userId && apiUserUrl
        ? { status: 'signed-in', userId, apiUserUrl, getToken }
        : { status: 'signed-out' };
    publish(next);
  });
}

/** The person's state, for personal parts of pages; `unknown` on the server and while hydrating. */
export function usePersonalSession(): PersonalSession {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => UNKNOWN,
  );
}

/** A session token's `sub` (its payload, read but not verified: api-user verifies), or null. */
export function subjectOf(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

/**
 * The token Clerk gave is someone else's: another person signed in on this browser since the
 * work started. Nothing was sent. A `NotSignedIn`, for code that only needs to know that.
 */
export class SomeoneElseSignedIn extends NotSignedIn {
  override name = 'SomeoneElseSignedIn';
}

type SignedIn = Extract<PersonalSession, { status: 'signed-in' }>;

/**
 * Clerk's token, if it is this person's (its `sub` is their Clerk user id; null when signed
 * out). Clerk's `getToken()` answers for whoever is signed in when it resolves, so anyone else's
 * is refused: `SomeoneElseSignedIn`.
 */
export async function personalToken(s: SignedIn): Promise<string | null> {
  const token = await s.getToken();
  if (token !== null && subjectOf(token) !== s.userId)
    throw new SomeoneElseSignedIn('Someone else is signed in now');
  return token;
}

/**
 * api-user for one person only (Codex, #117 round 4; Favourites and Share): a request goes out
 * only with this person's token (personalToken); otherwise nothing is sent.
 * Work started for one person can never act in another's account.
 */
export const personalApiUser = (s: SignedIn) =>
  apiUser(s.apiUserUrl, () => personalToken(s));
