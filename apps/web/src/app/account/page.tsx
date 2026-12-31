import type { Metadata } from 'next';
import { connection } from 'next/server';
import {
  ClerkManageAccount,
  FixtureManageAccount,
} from '@/components/account/manage-account';
import { OldSubmissionsLink } from '@/components/account/old-submissions-link';
import { YourConsent } from '@/components/account/your-consent';
import { ClerkYourData, FixtureYourData } from '@/components/account/your-data';
import { ButtonLink } from '@/components/page/button-link';
import { NarrowColumn, PageHeader } from '@/components/page/page-header';
import {
  clerkPublishableKey,
  e2eFixtures,
  stripeDonations,
} from '@/lib/config';
import { pageMetadata } from '@/lib/seo';
import { Card, Heading, Text } from '@heisreal/web-ui';

/** Never indexed: it's personal, and the same empty shell for every visitor. */
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      title: 'My profile',
      description: 'Your account and your choices.',
      path: '/account',
    }),
    robots: { index: false, follow: true },
  };
}

/**
 * My profile (M2 plan PR 8; mockup authenticated/profile.html). web's server renders the same
 * shell for everyone; the person's choices are filled in by the browser, with their space kept
 * so nothing jumps. Their stories are on /my-submissions. Personal details are Clerk's own panel
 * (decided 2026-10-25): no country, display name or notification settings (no emails in M2).
 */
export default async function ProfilePage() {
  await connection();
  // Monthly donors change or stop their gift on Stripe's portal, the same link as on /donate
  // (Joel 2026-11-28); shown only where OpenTofu sets it (`web_donations`).
  const donorPortalUrl = stripeDonations()?.donorPortalUrl;
  const manage = e2eFixtures() ? (
    <FixtureManageAccount />
  ) : clerkPublishableKey() ? (
    <ClerkManageAccount />
  ) : null;
  return (
    <main id="main" className="flex-1 py-12 sm:py-16">
      <NarrowColumn>
        <PageHeader
          title="My profile"
          lead="Your account and your choices. Only you can see this page."
        />
        <noscript>
          <Card asChild className="mb-6 p-6 text-center">
            <p>
              Your profile needs JavaScript. Please turn it on, or use a browser
              that has it, to see it.
            </p>
          </Card>
        </noscript>
        <OldSubmissionsLink />
        {manage && (
          <section aria-labelledby="your-account" className="mb-12">
            <Heading level={2} id="your-account" className="mb-5">
              Your account
            </Heading>
            <Card className="p-5 sm:p-6">
              <Text tone="quiet" className="mb-4">
                Your name, email address, password and Google sign-in are kept
                by our sign-in provider, Clerk. Change them there.
              </Text>
              {manage}
            </Card>
          </section>
        )}
        {donorPortalUrl && (
          <section aria-labelledby="stripe" className="mb-12">
            <Heading level={2} id="stripe" className="mb-5">
              Stripe
            </Heading>
            <Card className="p-5 sm:p-6">
              <Text tone="quiet" className="mb-4">
                Give monthly? Change or stop your gift on Stripe, our payment
                provider. Stripe emails you a sign-in link.
              </Text>
              <ButtonLink href={donorPortalUrl} variant="outline">
                Manage monthly gift
              </ButtonLink>
            </Card>
          </section>
        )}
        {manage && <YourConsent />}
        {e2eFixtures() ? (
          <FixtureYourData />
        ) : clerkPublishableKey() ? (
          <ClerkYourData />
        ) : null}
      </NarrowColumn>
    </main>
  );
}
