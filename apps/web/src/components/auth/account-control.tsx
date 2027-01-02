'use client';

import { SignOutButton, useAuth, useUser } from '@clerk/react';
import { cloneElement, useEffect, useMemo, useState } from 'react';
import {
  type AccountBootstrap,
  confirmAgreement,
  useAccountBootstrap,
} from '@/components/auth/account-bootstrap';
import type { SignedInPerson } from '@/components/auth/account-menu';
import { HeaderEnd } from '@/components/nav/header-end';
import { useKeptWords } from '@/components/share/leave-warning';
import { apiUser } from '@/lib/api-user';
import {
  personalApiUser,
  usePublishPersonalSession,
} from '@/lib/personal-session';
import { forgetShareStorageExcept } from '@/lib/share-storage';

/** What each of these controls is given: the server's guess (header-end.tsx) and api-user's address. */
interface ControlProps {
  looksSignedIn: boolean;
  apiUserUrl?: string;
}

/** Sign out's button with `first` run on the click, after what the menu it is in does itself. */
const alsoOnClick = (
  button: Parameters<SignedInPerson['signOut']>[0],
  first: () => void,
) =>
  cloneElement(button, {
    onClick: () => {
      button.props.onClick?.();
      first();
    },
  });

/**
 * Sign in / sign out, and the signed-in person's name, all from Clerk in the browser.
 * The name is shown, never stored: Clerk holds it. Once signed in, the browser calls
 * api-user's account bootstrap (`apiUserUrl`; account-bootstrap.ts); its failure changes
 * nothing here. It also tells the rest of the page who is signed in (personal-session.ts).
 */
export function AccountControl({ looksSignedIn, apiUserUrl }: ControlProps) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { userId, getToken } = useAuth();
  useAccountBootstrap(isSignedIn ? userId : null, apiUserUrl, () => getToken());
  // The rest of the page (hearts, browse's Favourites only) learns who is signed in from here.
  usePublishPersonalSession(
    isLoaded ? (isSignedIn ? userId : null) : undefined,
    apiUserUrl,
    () => getToken(),
  );
  useForgetOthersShareStorage(isLoaded, isSignedIn ? userId : null);
  // Words not yet saved, on every page: the browser's question, and sent when back online.
  const owner = isLoaded ? (isSignedIn && userId) || null : undefined;
  const api = useMemo(
    () =>
      owner && apiUserUrl
        ? personalApiUser({
            status: 'signed-in',
            userId: owner,
            apiUserUrl,
            getToken: () => getToken(),
          })
        : null,
    // getToken's identity changes on Clerk updates; the person is what matters.
    [owner, apiUserUrl],
  );
  useKeptWords(owner, api);

  if (!isLoaded || !isSignedIn)
    return (
      <HeaderEnd
        looksSignedIn={looksSignedIn}
        account={{ status: isLoaded ? 'signed-out' : 'loading' }}
      />
    );

  const name = nameOf(user);
  return (
    <HeaderEnd
      looksSignedIn={looksSignedIn}
      account={{
        status: 'signed-in',
        name,
        shortName: user.firstName || name,
        signOut: (button) => (
          <SignOutButton>
            {/* Clerk's button runs this first, then signs out. */}
            {alsoOnClick(button, () => forgetShareStorageExcept(null))}
          </SignOutButton>
        ),
      }}
    />
  );
}

/** The person's name, or their email address where Clerk has none. */
const nameOf = (user: NonNullable<ReturnType<typeof useUser>['user']>) =>
  user.fullName ||
  user.firstName ||
  user.primaryEmailAddress?.emailAddress ||
  '';

/**
 * Whenever Clerk has loaded, forget what the submit flow kept in this tab for anyone but the
 * person signed in now (everyone's when nobody is): their unsaved story text and unresolved
 * submissions (share-storage.ts). It doesn't wait to see a sign-out happen: Clerk's sign-out
 * leaves the page before reporting it, so the next page load does it. Sign out also does it
 * on the click, before Clerk signs out.
 */
function useForgetOthersShareStorage(
  isLoaded: boolean,
  userId: string | null | undefined,
) {
  useEffect(() => {
    if (!isLoaded) return;
    forgetShareStorageExcept(userId ?? null);
  }, [isLoaded, userId]);
}

/**
 * e2e only: the session token the fixtures send to the stub api-user (apps/web/e2e), which
 * accepts nothing else. Not a Clerk token; deployed sites never use the fixtures.
 */
/** e2e only: the fixtures' signed-in person, as Clerk's user id. */
export const E2E_FIXTURE_USER_ID = 'user_e2efixture';
/**
 * e2e only: who is signed in, as Clerk's user id names them everywhere on the page. The fixture
 * person, unless a test puts another one in this browser (localStorage `e2e-person`).
 */
export const e2eFixturePerson = (): string => {
  // The server never knows; nothing on screen depends on it.
  if (typeof window === 'undefined') return E2E_FIXTURE_USER_ID;
  const other = window.localStorage.getItem('e2e-person');
  return other && /^user_e2e[a-z0-9]{1,32}$/.test(other)
    ? other
    : E2E_FIXTURE_USER_ID;
};
/**
 * The fixture token: shaped like a session token (`header.payload.signature`, unsigned), whose
 * payload names the fixture person (`sub`, which the hearts check before sending) and, when a
 * test gives its browser one (localStorage `e2e-session`), its own session, so the stub keeps
 * that test's hearts apart from every other test's (tests run in parallel).
 */
export const e2eFixtureToken = async (): Promise<string> => {
  const stored = window.localStorage.getItem('e2e-session');
  const session = stored && /^[a-z0-9-]{1,64}$/.test(stored) ? stored : '';
  const payload = btoa(JSON.stringify({ sub: e2eFixturePerson(), session }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `e2e.${payload}.fixture`;
};

/**
 * e2e only: the session is unknown on the server and in the browser's first render, as while Clerk
 * loads. The fixtures then say who is looking: at once, or when a test gives its browser
 * `window.e2eHoldSession` (a promise) before the page loads, once that settles.
 */
function useE2eSessionHeld(): boolean {
  const [held, setHeld] = useState(true);
  useEffect(() => {
    const { e2eHoldSession: hold } = window as {
      e2eHoldSession?: Promise<unknown>;
    };
    if (!hold) return setHeld(false);
    let live = true;
    void hold.then(() => live && setHeld(false));
    return () => {
      live = false;
    };
  }, []);
  return held;
}

/**
 * e2e only: each `e2e-renew-session` event on the window draws the header again, then every part of the
 * page that reads the account. `data-e2e-renewals` on the document then counts it.
 */
function useE2eRenewals(
  userId: string | null | undefined,
  account: AccountBootstrap,
) {
  const [renewals, setRenewals] = useState(0);
  useEffect(() => {
    const renew = () => setRenewals((n) => n + 1);
    window.addEventListener('e2e-renew-session', renew);
    return () => window.removeEventListener('e2e-renew-session', renew);
  }, []);
  useEffect(() => {
    if (!renewals || !userId || account.status !== 'ready') return;
    // The same agreement again changes nothing, and wakes those who read the account.
    confirmAgreement(userId, 'termsOfUse', account.account.termsOfUse);
    document.documentElement.dataset.e2eRenewals = String(renewals);
    // Once for each renewal, not for the account it has just woken.
  }, [renewals]);
}

/**
 * e2e fixture (E2E_FIXTURES): the signed-in header without Clerk. It calls the account bootstrap
 * like the real one, with the fixture token. Sign out signs out on this page without leaving it,
 * as a sign-out in another tab reaches this one (Clerk keeps a browser's tabs in step), so tests
 * can see what a page does when its person goes. The event `e2e-renew-session` draws it again, as
 * Clerk does when it renews the session (useE2eRenewals).
 */
export function FixtureSignedInAccount({
  name,
  looksSignedIn,
  apiUserUrl,
}: ControlProps & { name: string }) {
  const [signedOut, setSignedOut] = useState(false);
  const held = useE2eSessionHeld();
  const userId = held ? undefined : signedOut ? null : e2eFixturePerson();
  const account = useAccountBootstrap(userId, apiUserUrl, e2eFixtureToken);
  // A new function each time this is drawn, as AccountControl gives.
  usePublishPersonalSession(userId, apiUserUrl, () => e2eFixtureToken());
  // After the line above: whatever it draws again finds the new function.
  useE2eRenewals(userId, account);
  useFixtureKeptWords(userId, apiUserUrl);
  if (held || signedOut)
    return (
      <HeaderEnd
        looksSignedIn={looksSignedIn}
        account={{ status: held ? 'loading' : 'signed-out' }}
      />
    );
  return (
    <HeaderEnd
      looksSignedIn={looksSignedIn}
      account={{
        status: 'signed-in',
        name,
        shortName: name.split(' ')[0],
        signOut: (button) => alsoOnClick(button, () => setSignedOut(true)),
      }}
    />
  );
}

/**
 * e2e fixture: words not yet saved, for the fixture person, with the stub api-user.
 */
function useFixtureKeptWords(
  userId: string | null | undefined,
  apiUserUrl?: string,
) {
  // Undefined while not known yet (as Clerk loading).
  const [owner, setOwner] = useState<string | null>();
  useEffect(() => {
    if (userId === undefined) return;
    setOwner(userId && e2eFixturePerson());
  }, [userId]);
  const api = useMemo(
    () => (owner && apiUserUrl ? apiUser(apiUserUrl, e2eFixtureToken) : null),
    [owner, apiUserUrl],
  );
  useForgetOthersShareStorage(owner !== undefined, owner);
  useKeptWords(owner, api);
}

/** e2e fixture (E2E_FIXTURES): the signed-out control, without Clerk. */
export function FixtureSignedOutAccount({
  looksSignedIn,
}: Pick<ControlProps, 'looksSignedIn'>) {
  const held = useE2eSessionHeld();
  usePublishPersonalSession(
    held ? undefined : null,
    undefined,
    e2eFixtureToken,
  );
  return (
    <HeaderEnd
      looksSignedIn={looksSignedIn}
      account={{ status: held ? 'loading' : 'signed-out' }}
    />
  );
}
