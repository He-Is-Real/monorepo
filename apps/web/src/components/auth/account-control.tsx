'use client';

import { SignOutButton, useAuth, useUser } from '@clerk/react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Popover } from 'radix-ui';
import {
  cloneElement,
  type ReactElement,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Button, Icon, PopoverPanel, Text } from '@heisreal/web-ui';
import { useAccountBootstrap } from '@/components/auth/account-bootstrap';
import { SiteLink } from '@/components/nav/site-link';
import { useKeptWords } from '@/components/share/leave-warning';
import { apiUser } from '@/lib/api-user';
import {
  personalApiUser,
  usePublishPersonalSession,
} from '@/lib/personal-session';
import { keepBlockListSearch } from '@/lib/block-list-search';
import { signInHref } from '@/lib/return-path';
import { forgetShareStorageExcept } from '@/lib/share-storage';

/**
 * Sign in / sign out, and the signed-in person's name, all from Clerk in the browser.
 * The name is shown, never stored: Clerk holds it. Once signed in, the browser calls
 * api-user's account bootstrap (`apiUserUrl`; account-bootstrap.ts); its failure changes
 * nothing here. It also tells the rest of the page who is signed in (personal-session.ts).
 */
export function AccountControl({ apiUserUrl }: { apiUserUrl?: string }) {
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

  // Same size while Clerk loads, so the header doesn't jump.
  if (!isLoaded) return <div className="h-11 w-20" aria-hidden="true" />;

  if (!isSignedIn) return <SignedOutAccount />;

  const name =
    user.fullName ||
    user.firstName ||
    user.primaryEmailAddress?.emailAddress ||
    '';
  return (
    <SignedInAccount
      name={name}
      shortName={user.firstName || name}
      signOut={(button) => (
        <SignOutButton>
          {cloneElement(button as ReactElement<{ onClick?: () => void }>, {
            // Clerk's button runs this first, then signs out.
            onClick: () => forgetShareStorageExcept(null),
          })}
        </SignOutButton>
      )}
    />
  );
}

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
 * What a signed-in person sees in the header, from the design (authenticated/home-signed-in:
 * avatar, first name, ▾): a compact button no wider than the header's account slot
 * (site-header.tsx), so it never pushes the header onto a second row. The first name shows
 * from 640 px and truncates to fit; phones get the avatar only.
 * It opens a panel with the full name, My submissions, My profile and Sign out. Presentational, so the
 * e2e suite can render it without a Clerk session (site-header.tsx, E2E_FIXTURES). `signOut` wraps the Sign out
 * button (Clerk's SignOutButton in the app).
 */
export function SignedInAccount({
  name,
  shortName = name,
  signOut,
}: {
  name: string;
  shortName?: string;
  signOut: (button: React.ReactElement) => React.ReactNode;
}) {
  const initial = [...name.trim()][0]?.toUpperCase() ?? '?';
  /* eslint-disable @heisreal/web-ui/no-text-look -- the header's account menu keeps its own look
     (round 3: the site's menus and footer keep their own links, one component each). */
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Account: ${name}`}
        className="inline-flex min-h-11 min-w-11 max-w-full items-center justify-center gap-2 rounded-lg px-1 text-sm text-secondary-text transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent sm:pr-2"
      >
        {/* The initial is drawn, not written (WCAG 2.5.3, label in name): as text it would make
            the visible words "B Bartholomew", which the spoken name "Account: Bartholomew …"
            doesn't contain. */}
        <span
          aria-hidden="true"
          data-initial={initial}
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground before:content-[attr(data-initial)]"
        />
        <span
          aria-hidden="true"
          className="hidden min-w-0 truncate font-medium text-foreground sm:inline"
        >
          {shortName}
        </span>
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="hidden size-4 shrink-0 fill-none stroke-current sm:block"
          strokeWidth="2"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </Popover.Trigger>
      <PopoverPanel aria-label="Account" className="p-4">
        <Text
          size="small"
          tone="quiet"
          className="mb-3 [overflow-wrap:anywhere]"
        >
          Signed in as{' '}
          <Text as="span" size="inherit" tone="normal" weight="bold">
            {name}
          </Text>
        </Text>
        <SiteLink
          href="/my-submissions"
          className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Icon name="document" className="size-4" />
          My submissions
        </SiteLink>
        <SiteLink
          href="/account"
          className="mb-2 flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-4 fill-none stroke-current"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
          </svg>
          My profile
        </SiteLink>
        {signOut(
          <Button variant="outline" className="w-full">
            Sign out
          </Button>,
        )}
      </PopoverPanel>
    </Popover.Root>
  );
  /* eslint-enable @heisreal/web-ui/no-text-look */
}

/**
 * What a signed-out visitor sees in the header: Sign in. (Favourites are a switch on browse now,
 * not a page: Joel, 2026-11-14.)
 */
export function SignedOutAccount() {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 sm:w-full sm:gap-2 xl:@min-[78rem]:w-auto">
      <SignInLink />
    </div>
  );
}

/**
 * "Sign in": a link to the sign-in page, which returns the person to this page afterwards. In the
 * two-row header it fills the account slot (site-header.tsx), so it ends where the row does.
 */
export function SignInLink() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  return (
    <Button asChild className="px-4 sm:w-full xl:@min-[78rem]:w-auto">
      <a
        href={signInHref(`${pathname}${search ? `?${search}` : ''}`)}
        onClick={keepBlockListSearch}
      >
        Sign in
      </a>
    </Button>
  );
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
 * e2e only: a test can keep the page's session unknown, as while Clerk is still loading, by
 * giving its browser `window.e2eHoldSession` (a promise) before the page loads; the fixtures say
 * who is looking once it settles. Without it they say at once. Nothing on screen depends on it, so
 * the server's page and the browser's first render match.
 */
function useE2eSessionHeld(): boolean {
  const [held, setHeld] = useState(
    () =>
      typeof window !== 'undefined' &&
      (window as { e2eHoldSession?: Promise<unknown> }).e2eHoldSession !==
        undefined,
  );
  useEffect(() => {
    const hold = (window as { e2eHoldSession?: Promise<unknown> })
      .e2eHoldSession;
    if (!hold) return;
    let live = true;
    void hold.then(() => live && setHeld(false));
    return () => {
      live = false;
    };
  }, []);
  return held;
}

/**
 * e2e fixture (E2E_FIXTURES): the signed-in header without Clerk. It calls the account bootstrap
 * like the real one, with the fixture token. Sign out signs out on this page without leaving it,
 * as a sign-out in another tab reaches this one (Clerk keeps a browser's tabs in step), so tests
 * can see what a page does when its person goes.
 */
export function FixtureSignedInAccount({
  name,
  apiUserUrl,
}: {
  name: string;
  apiUserUrl?: string;
}) {
  const [signedOut, setSignedOut] = useState(false);
  const held = useE2eSessionHeld();
  const userId = held ? undefined : signedOut ? null : e2eFixturePerson();
  useAccountBootstrap(userId, apiUserUrl, e2eFixtureToken);
  usePublishPersonalSession(userId, apiUserUrl, e2eFixtureToken);
  useFixtureKeptWords(userId, apiUserUrl);
  if (signedOut) return <SignedOutAccount />;
  return (
    <SignedInAccount
      name={name}
      shortName={name.split(' ')[0]}
      signOut={(button) =>
        cloneElement(button as ReactElement<{ onClick?: () => void }>, {
          onClick: () => setSignedOut(true),
        })
      }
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
export function FixtureSignedOutAccount() {
  const held = useE2eSessionHeld();
  usePublishPersonalSession(
    held ? undefined : null,
    undefined,
    e2eFixtureToken,
  );
  return <SignedOutAccount />;
}
