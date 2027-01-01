import { connection } from 'next/server';
import { Suspense } from 'react';
import { Button, Text } from '@heisreal/web-ui';
import {
  AccountControl,
  FixtureSignedInAccount,
  FixtureSignedOutAccount,
} from '@/components/auth/account-control';
import { ConsentPrompts } from '@/components/consent/consent-prompts';
import { PrivacyNoticeBanner } from '@/components/consent/privacy-notice-banner';
import { Logo } from '@/components/logo';
import { HeaderEnd } from '@/components/nav/header-end';
import { NavLinks, SHARE_HREF } from '@/components/nav/site-nav';
import { SiteLink } from '@/components/nav/site-link';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import {
  apiUserUrl,
  clerkPublishableKey,
  e2eFixtures,
  e2eSignedInName,
} from '@/lib/config';
import { looksSignedIn } from '@/lib/signed-in-hint';

/**
 * The site header: home link, the main navigation, "Share your story", the theme toggle and the
 * account area. The header itself is static, in the HTML as it arrives (no JavaScript needed for
 * the navigation, no layout shift when a stream lands late). The account area renders per
 * request (HeaderAccount: OpenTofu sets the publishable key on the Cloud Run service; images
 * are built once for every environment), and its room is held until the browser knows who is
 * looking (header-end.tsx). Without a key (e.g. local dev without one) there's no sign-in control.
 *
 * Layout (mobile first, 44 px targets): the logo and the actions share the first row and the
 * actions stay right-aligned, signed in or out, whatever the name. Phones get a menu button, which
 * holds a signed-in person's account too. From 640 px there are two rows: 10 px of space above and
 * below the first, a line across the whole window (the links' row reaches out over the header's side
 * padding to draw it), then the links, centred, a staff member's "Admin" link with them. From 1280 px
 * it's a three-column grid, the links in the middle column of the first row, while the header is at
 * least 78 rem wide: rem grows with the reader's text size, so with large text (200%) the links keep
 * their own row instead of running over the logo.
 *
 * With enlarged text the phone header stays in wider windows too, until the logo and the actions fit
 * on one line (HLT-1). They need 34.5 rem and 60 px (the logo's picture and other parts that don't
 * grow): 612 px at normal text, so never more than 640 px there. All seven links fit by then. It is
 * the same for everyone, so nothing changes as a staff member's "Admin" arrives.
 * The header is wider than the page (up to 1440 px, like the mockup's full-width nav), so that
 * row has room.
 */
export function SiteHeader() {
  return (
    <>
      <header className="@container relative border-b border-border">
        <div className="mx-auto flex max-w-[90rem] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:@min-[calc(34.5rem+60px)]:gap-y-0 sm:@min-[calc(34.5rem+60px)]:px-10 sm:@min-[calc(34.5rem+60px)]:pt-2.5 sm:@min-[calc(34.5rem+60px)]:pb-0 xl:@min-[78rem]:grid xl:@min-[78rem]:py-2 xl:@min-[78rem]:grid-cols-[max-content_minmax(0,1fr)_auto]">
          <Text asChild size="inherit" tone="normal">
            <SiteLink
              href="/"
              className="col-start-1 row-start-1 inline-flex min-h-11 min-w-11 items-center justify-center gap-2 justify-self-start rounded-md"
              aria-label="He Is Real Today, home"
            >
              <Logo size={36} />
              {/* eslint-disable-next-line @heisreal/web-ui/no-text-look -- the wordmark beside the logo, part of the brand, not text */}
              <span className="hidden text-sm font-semibold tracking-wide sm:@min-[calc(34.5rem+60px)]:inline">
                He Is Real Today
              </span>
            </SiteLink>
          </Text>
          <NavLinks className="hidden sm:@min-[calc(34.5rem+60px)]:order-last sm:@min-[calc(34.5rem+60px)]:-mx-10 sm:@min-[calc(34.5rem+60px)]:mt-2.5 sm:@min-[calc(34.5rem+60px)]:block sm:@min-[calc(34.5rem+60px)]:basis-[calc(100%+5rem)] sm:@min-[calc(34.5rem+60px)]:border-t sm:@min-[calc(34.5rem+60px)]:border-border sm:@min-[calc(34.5rem+60px)]:px-2.5 xl:@min-[78rem]:order-none xl:@min-[78rem]:mx-0 xl:@min-[78rem]:mt-0 xl:@min-[78rem]:px-0 xl:@min-[78rem]:col-span-1 xl:@min-[78rem]:col-start-2 xl:@min-[78rem]:row-start-1 xl:@min-[78rem]:justify-self-end xl:@min-[78rem]:border-0" />
          <div
            data-header-actions=""
            className="col-start-3 row-start-1 ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 sm:@min-[calc(34.5rem+60px)]:gap-2"
          >
            <Button
              asChild
              className="hidden px-4 sm:@min-[calc(34.5rem+60px)]:inline-flex"
            >
              <SiteLink href={SHARE_HREF}>Share your story</SiteLink>
            </Button>
            <ThemeToggle />
            <HeaderAccount />
          </div>
        </div>
      </header>
      {/* After sign-in, in the browser: the sign-up step and the testimony banner. */}
      <Suspense fallback={null}>
        <ConsentPrompts />
      </Suspense>
      {/* Every visitor: the privacy notice changed since this browser last showed it. */}
      <Suspense fallback={null}>
        <PrivacyNoticeBanner />
      </Suspense>
    </>
  );
}

/**
 * The account area and the phones' menu button: per request, so it reads the deployment's Clerk
 * key and api-user's address (and e2e fixtures). api-user's address is only handed to the browser.
 * Not in a Suspense boundary of its own: the page's first HTML holds the right room at once.
 */
async function HeaderAccount() {
  await connection();
  const publishableKey = clerkPublishableKey();
  const apiUser = apiUserUrl();
  const fixtureName = e2eSignedInName();
  const fixtures = e2eFixtures();
  // Clerk itself is the site's one ClerkProvider (app/layout.tsx), there only with a key.
  if (!fixtures && !publishableKey)
    return <HeaderEnd account={{ status: 'none' }} looksSignedIn={false} />;
  const guess = await looksSignedIn();
  if (!fixtures)
    return <AccountControl apiUserUrl={apiUser} looksSignedIn={guess} />;
  // e2e: a stand-in for Clerk's control, signed out or signed in (never in deployments).
  return fixtureName ? (
    <FixtureSignedInAccount
      name={fixtureName}
      apiUserUrl={apiUser}
      looksSignedIn={guess}
    />
  ) : (
    <FixtureSignedOutAccount looksSignedIn={guess} />
  );
}
