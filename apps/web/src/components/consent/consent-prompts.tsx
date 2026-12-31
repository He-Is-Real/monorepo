'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';
import {
  termsRefused,
  termsUpToDate,
  useAccountState,
} from '@/components/auth/account-bootstrap';
import { Button, Notice, Text } from '@heisreal/web-ui';
import { storyAgreementsNeeded } from '@/lib/agreements';
import {
  forgetBlockListSearch,
  keepBlockListSearch,
} from '@/lib/block-list-search';
import {
  isBlockList,
  SIGN_IN_PATH,
  stepReturnPath,
  withReturnTo,
} from '@/lib/return-path';
import { changedTitle } from './agreement-words';

/** The terms of use on the person's account: at sign-up, and after the terms change (plan 4e). */
export const TERMS_AGREEMENT_PATH = '/consent/terms';
/** The testimony consent and the sharing principles after a newer version (the banner's step). */
export const TESTIMONY_CONSENT_PATH = '/consent/testimony';

/**
 * Pages a person who hasn't agreed to the latest terms of use may stay on: the step itself,
 * sign-in, and the legal texts they may want to read first (with their numbered versions).
 */
const OPEN_BEFORE_TERMS = [
  TERMS_AGREEMENT_PATH,
  SIGN_IN_PATH,
  '/privacy',
  '/terms',
  '/testimony-consent',
  '/social-media-sharing-consent',
];
/** `/privacy/versions/3`, `/terms/versions/0`: one numbered version, nothing else. */
const LEGAL_DOCUMENT_VERSION =
  /^\/(privacy|terms|testimony-consent|social-media-sharing-consent)\/versions\/(0|[1-9][0-9]{0,8})$/;

/**
 * The step at `path` with `redirect_url` set to where the person is now (`here`); on a step
 * already, to the page that step returns to (return-path.ts), so it is never nested.
 */
export function withReturn(path: string, here: string): string {
  return withReturnTo(path, stepReturnPath(here));
}

/**
 * To the terms step with a full page load, coming back to where the person is now: for a refusal
 * from api-user (`terms_agreement_required`). The account check may have taken them to the step
 * already while the request was on its way (`ConsentPrompts`); then they stay where they are, and
 * the step keeps its return address.
 */
export function goToTermsAgreement(): void {
  const { pathname, search } = window.location;
  if (pathname === TERMS_AGREEMENT_PATH) return;
  keepBlockListSearch();
  window.location.assign(
    withReturn(TERMS_AGREEMENT_PATH, `${pathname}${search}`),
  );
}

/** Moves to another page of the site within this page: set while the header is shown. */
let moveTo: ((href: string) => void) | null = null;
/** The address the person was sent to the terms step from, for a refusal there. */
let sentFrom: string | null = null;
const address = () => `${window.location.pathname}${window.location.search}`;

/**
 * To the terms step as `goToTermsAgreement`, without loading a page in full, so what only this
 * page holds (words the browser's storage refused) is still here when they come back. The step
 * waits for their account, read again first: what this page knew of it is out of date.
 */
export function goToTermsInPage(): void {
  if (!moveTo) return goToTermsAgreement();
  if (window.location.pathname === TERMS_AGREEMENT_PATH) return;
  sentFrom = address();
  termsRefused();
  moveTo(withReturn(TERMS_AGREEMENT_PATH, sentFrom));
}

/**
 * Whether the person is back on the page they were sent to the terms step from, without having
 * agreed: it stays as they left it, and its next save asks again.
 */
export const backWithoutAgreeing = (): boolean =>
  sentFrom === address() && !termsUpToDate();

// "Not now" on the banner lasts for this page load only (nothing is stored in the browser): the
// next page load asks again, as long as the account still needs it.
let bannerDismissed = false;
const listeners = new Set<() => void>();
export function dismissTestimonyBanner(): void {
  bannerDismissed = true;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * The agreement prompts after sign-in (plan 4e), from what the header's account bootstrap found
 * (account-bootstrap.ts); all in the browser, since web's server never knows who is signed in
 * (personal parts of pages are filled in by the browser).
 *
 * - **The terms of use:** someone who hasn't agreed to the latest version (a new account, or the
 *   terms changed since) is taken to the step (`/consent/terms`), and back to this page afterwards.
 *   Until then the site is theirs to read, but not to use signed in: the database refuses their
 *   hearts and stories. Someone sent there from Share by a refusal (`goToTermsInPage`) can go Back
 *   to the words they were writing.
 * - **The banner:** someone who agreed to an older testimony consent or older sharing principles
 *   (SP1) than the latest is asked to read what changed and agree again (`/consent/testimony`). It
 *   only gates starting or changing a story: their published stories stay up whatever they choose.
 *   Someone who has never agreed is asked when they start their first story, not here.
 *
 * If the bootstrap failed or hasn't answered, nothing happens: it blocks nothing.
 */
export function ConsentPrompts() {
  const account = useAccountState();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const dismissed = useSyncExternalStore(
    subscribe,
    () => bannerDismissed,
    () => false,
  );
  const here = `${pathname}${search ? `?${search}` : ''}`;

  useEffect(() => {
    moveTo = (href) => router.push(href);
    return () => {
      moveTo = null;
    };
  }, [router]);
  // Signed out: the next person hasn't been sent anywhere.
  useEffect(() => {
    if (account.status === 'idle') sentFrom = null;
  }, [account.status]);

  const openBeforeTerms =
    OPEN_BEFORE_TERMS.includes(pathname) ||
    LEGAL_DOCUMENT_VERSION.test(pathname);
  // Anywhere but the Block list and the steps back to it, its kept searches are no longer wanted.
  const onTheWayBack =
    openBeforeTerms ||
    pathname === TESTIMONY_CONSENT_PATH ||
    isBlockList(pathname);
  useEffect(() => {
    if (!onTheWayBack) forgetBlockListSearch();
  }, [onTheWayBack]);

  const needsTerms =
    account.status === 'ready' &&
    !account.account.termsOfUse.upToDate &&
    !openBeforeTerms;
  useEffect(() => {
    if (!needsTerms || backWithoutAgreeing()) return;
    keepBlockListSearch();
    router.replace(withReturn(TERMS_AGREEMENT_PATH, here));
  }, [needsTerms, here, router]);

  const changed =
    account.status === 'ready' && account.account.termsOfUse.upToDate
      ? storyAgreementsNeeded(account.account).filter((a) => a.agreed !== null)
      : [];
  const showBanner =
    changed.length > 0 &&
    !dismissed &&
    pathname !== TESTIMONY_CONSENT_PATH &&
    pathname !== '/share';
  if (!showBanner) return null;

  return (
    <div className="mx-auto max-w-[90rem] px-4 pt-4 sm:px-10">
      <Notice
        kind="info"
        as="section"
        aria-labelledby="consent-banner-title"
        data-consent-banner=""
      >
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-0 flex-[1_1_20rem]">
            <Text as="h2" weight="bold" tone="normal" id="consent-banner-title">
              {changedTitle(changed.map((a) => a.document))}
            </Text>
            <Text size="small">
              Please read what’s changed and agree before you start or change a
              story. Your published stories stay up either way.
            </Text>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap gap-2">
            <Button asChild wrap>
              <Link
                href={withReturn(TESTIMONY_CONSENT_PATH, here)}
                onClick={keepBlockListSearch}
              >
                Read what’s changed
              </Link>
            </Button>
            <Button variant="outline" wrap onClick={dismissTestimonyBanner}>
              Not now
            </Button>
          </div>
        </div>
      </Notice>
    </div>
  );
}
