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
import { MobileNav, NavLinks, SHARE_HREF } from '@/components/nav/site-nav';
import { SiteLink } from '@/components/nav/site-link';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import {
  apiUserUrl,
  clerkPublishableKey,
  e2eFixtures,
  e2eSignedInName,
} from '@/lib/config';

/**
 * The site header: home link, the main navigation, "Share your story", the theme toggle and the
 * account area. The header itself is static, in the HTML as it arrives (no JavaScript needed for
 * the navigation, no layout shift when a stream lands late). Only the account area renders per
 * request (HeaderAccount: OpenTofu sets the publishable key on the Cloud Run service; images
 * are built once for every environment), in a slot of fixed width. Without a key
 * (e.g. local dev without one) there's no sign-in control.
 *
 * Layout (mobile first, 44 px targets): the logo and the actions share the first row and the
 * actions stay right-aligned, signed in or out, whatever the name. It's a row that wraps: with
 * large text (200%) the actions move under the logo, and onto more lines if they need to, rather
 * than off the screen. Phones get a menu button. From 640 px there are two rows (BWF3): 10 px of
 * space above and below the first, a line across the whole window (the links' row reaches out over
 * the header's side padding to draw it), then the links, centred. That row is a grid whose last
 * column is never narrower than a staff member's "Admin" link and the gap before it (4.25 rem, or 5
 * rem with the wider gap), whoever is looking, so nothing moves when the link arrives. Where the
 * text is too large to centre the links beside that room, they sit left of the centre. From 1280 px
 * it's a three-column grid, the links in the middle column of the first row, while the header is at
 * least 78 rem wide: rem grows with the reader's text size, so with large text (200%) the links
 * keep their own row instead of running over the logo.
 * The header is wider than the page (up to 1440 px, like the mockup's full-width nav), so that
 * row has room.
 */
export function SiteHeader() {
  return (
    <>
      <header className="@container relative border-b border-border">
        <div className="mx-auto flex max-w-[90rem] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:gap-y-0 sm:px-10 sm:pt-2.5 sm:pb-0 xl:@min-[78rem]:grid xl:@min-[78rem]:py-2 xl:@min-[78rem]:grid-cols-[max-content_minmax(0,1fr)_auto]">
          <Text asChild size="inherit" tone="normal">
            <SiteLink
              href="/"
              className="col-start-1 row-start-1 inline-flex min-h-11 min-w-11 items-center justify-center gap-2 justify-self-start rounded-md"
              aria-label="He Is Real Today, home"
            >
              <Logo size={36} />
              {/* eslint-disable-next-line @heisreal/web-ui/no-text-look -- the wordmark beside the logo, part of the brand, not text */}
              <span className="hidden text-sm font-semibold tracking-wide sm:inline">
                He Is Real Today
              </span>
            </SiteLink>
          </Text>
          <NavLinks className="hidden sm:order-last sm:-mx-10 sm:mt-2.5 sm:grid sm:basis-[calc(100%+5rem)] sm:grid-cols-[minmax(0,1fr)_auto_minmax(4.25rem,1fr)] sm:border-t sm:border-border sm:px-2.5 sm:@min-[47rem]:grid-cols-[minmax(0,1fr)_auto_minmax(5rem,1fr)] xl:@min-[78rem]:block xl:@min-[78rem]:order-none xl:@min-[78rem]:mx-0 xl:@min-[78rem]:mt-0 xl:@min-[78rem]:px-0 xl:@min-[78rem]:col-span-1 xl:@min-[78rem]:col-start-2 xl:@min-[78rem]:row-start-1 xl:@min-[78rem]:justify-self-end xl:@min-[78rem]:border-0" />
          <div
            data-header-actions=""
            className="col-start-3 row-start-1 ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2"
          >
            <Button asChild className="hidden px-4 sm:inline-flex">
              <SiteLink href={SHARE_HREF}>Share your story</SiteLink>
            </Button>
            <ThemeToggle />
            <div
              data-account-slot=""
              className="flex w-32 max-w-full shrink-0 justify-end sm:w-36 sm:justify-start xl:@min-[78rem]:w-48 xl:@min-[78rem]:justify-end"
            >
              <Suspense fallback={ACCOUNT_PLACEHOLDER}>
                <HeaderAccount />
              </Suspense>
            </div>
            <MobileNav />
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
 * The account area has one width whatever it holds (this placeholder while it streams in or
 * Clerk loads, and all a visitor without JavaScript gets; "Sign in"; or the signed-in control,
 * whose name truncates to fit), so Share and the theme toggle never move when it resolves:
 * 128 px on phones (Sign in, or the avatar alone); 144 px in the two-row header (avatar, a first
 * name of about 8 letters, ▾), where the control starts beside the theme toggle, so a short name
 * leaves its spare room after it, not before it; and 192 px, at the row's end, from 1280 px, where
 * the links share the row: that leaves them room for a staff member's "Admin" link after Donate
 * (Joel, 2026-11-20), with or without a scrollbar.
 * Its width is in rem, so it grows with the text; on a screen narrower than that it takes the
 * screen's width instead.
 */
const ACCOUNT_PLACEHOLDER = <div className="h-11 w-20" aria-hidden="true" />;

/**
 * The account area: per request, so it reads the deployment's Clerk key and api-user's address
 * (and e2e fixtures). api-user's address is only handed to the browser.
 */
async function HeaderAccount() {
  await connection();
  const publishableKey = clerkPublishableKey();
  const apiUser = apiUserUrl();
  const fixtureName = e2eSignedInName();
  // e2e: a stand-in for Clerk's control, signed out or signed in (never in deployments).
  if (e2eFixtures())
    return fixtureName ? (
      <FixtureSignedInAccount name={fixtureName} apiUserUrl={apiUser} />
    ) : (
      <FixtureSignedOutAccount />
    );
  // Clerk itself is the site's one ClerkProvider (app/layout.tsx), there only with a key.
  if (!publishableKey) return null;
  return <AccountControl apiUserUrl={apiUser} />;
}
