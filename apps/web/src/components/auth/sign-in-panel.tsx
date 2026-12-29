'use client';

import { SignIn } from '@clerk/react';
import { useEffect } from 'react';
import {
  TERMS_AGREEMENT_PATH,
  withReturn,
} from '@/components/consent/consent-prompts';
import { Card, Text } from '@heisreal/web-ui';

/**
 * Clerk's own sign-in, with sign-up in the same flow (`withSignUp`: an email without an account
 * continues to sign-up), in the browser only. Google and email, as the instance allows
 * (with a password or an email code); never Apple. Afterwards Clerk sends the person to `returnTo`, a path on this site
 * (return-path.ts). Hash routing keeps every step on /sign-in. Clerk's colours, font and corners
 * are the site's tokens, so it follows the light and dark themes. The page's "Welcome" is its
 * only h1, so Clerk's own h1 (each step's title) is hidden and the page labels the form. Clerk
 * is the site's one ClerkProvider (app/layout.tsx).
 */
export function SignInPanel({ returnTo }: { returnTo: string }) {
  useSafeAddress(returnTo);
  return (
    <SignIn
      routing="hash"
      withSignUp
      {...clerkReturns(returnTo)}
      appearance={APPEARANCE}
    />
  );
}

/** The addresses Clerk is given, and sends to Google's sign-in. */
const clerkReturns = (returnTo: string) => ({
  forceRedirectUrl: returnTo,
  // A new account goes straight to the terms of use (plan 4e), then on to returnTo.
  signUpForceRedirectUrl: withReturn(TERMS_AGREEMENT_PATH, returnTo),
});

/**
 * Puts the safe `returnTo` in this page's own address too: Clerk sends that address when Google is
 * pressed, and an old link's can hold a blocked person's email or IP address (return-path.ts).
 */
function useSafeAddress(returnTo: string) {
  useEffect(() => {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get('redirect_url');
    if (raw === null || raw === returnTo) return;
    url.searchParams.set('redirect_url', returnTo);
    window.history.replaceState(null, '', url);
  }, [returnTo]);
}

const TOUCH_TARGET = '2.75rem';
/**
 * The site's text box edge (`--input`: 3:1 or more on every surface, light and dark). Clerk draws
 * its own edge as a 1 px shadow of `colorBorder` at about a tenth of its strength, 1.0:1 to
 * 1.1:1 on the card, under WCAG 1.4.11's 3:1; a border keeps Clerk's shadows, focus
 * ring included, and edges the email box, the code boxes and the Google button as the site's own
 * boxes are.
 */
const EDGE = {
  // Clerk sets `border-width: 0` under `[data-variant]`, which outranks a plain element style.
  '&, &[data-variant]': {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--input)',
  },
};

const APPEARANCE = {
  variables: {
    colorPrimary: 'var(--primary)',
    colorPrimaryForeground: 'var(--primary-foreground)',
    colorBackground: 'var(--card)',
    colorForeground: 'var(--foreground)',
    colorMutedForeground: 'var(--secondary-text)',
    colorInput: 'var(--input-background)',
    colorInputForeground: 'var(--foreground)',
    colorNeutral: 'var(--foreground)',
    colorBorder: 'var(--input)',
    colorRing: 'var(--ring)',
    colorDanger: 'var(--danger)',
    fontFamily: 'var(--font-sans)',
    borderRadius: 'var(--radius)',
  },
  elements: {
    // As wide as the column allows, never wider than the screen (320 px phones).
    rootBox: { width: '100%' },
    cardBox: { width: '100%', maxWidth: '100%' },
    // Clerk renders each step's title as an h1; the page's "Welcome" is the only one. The
    // code step's subtitle carries its title instead (CLERK_LOCALIZATION, clerk-browser.tsx).
    headerTitle: { display: 'none' },
    // 44 px touch targets (AGENTS.md). Clerk's controls are 32 px or smaller by default.
    // `button` is every Clerk button (Google, Continue, Edit, Resend, other methods…).
    button: { minHeight: TOUCH_TARGET, minWidth: TOUCH_TARGET },
    socialButtonsBlockButton: EDGE,
    formFieldInput: { minHeight: TOUCH_TARGET, ...EDGE },
    // The code boxes sit under one real input, which takes their height.
    otpCodeFieldInput: { minHeight: TOUCH_TARGET, ...EDGE },
    // The taller link would otherwise sit below its line ("Don't have any of these? Get help").
    footerAction: { alignItems: 'center' },
    footerActionLink: {
      display: 'inline-flex',
      alignItems: 'center',
      minHeight: TOUCH_TARGET,
    },
    // "Back": the label inside the link sets the link's size.
    backLink: {
      display: 'inline-flex',
      alignItems: 'center',
      minHeight: TOUCH_TARGET,
      minWidth: TOUCH_TARGET,
    },
    formFieldAction: {
      display: 'inline-flex',
      alignItems: 'center',
      minHeight: TOUCH_TARGET,
    },
  },
};

/**
 * e2e only (E2E_FIXTURES): the page without Clerk, which loads from Clerk's servers (the suite
 * runs without the network; the real one is checked on dev). A box the size of Clerk's
 * card, saying where sign-in and sign-up would return to.
 */
export function FixtureSignInPanel({ returnTo }: { returnTo: string }) {
  useSafeAddress(returnTo);
  const returns = clerkReturns(returnTo);
  return (
    <Card
      data-sign-in-fixture=""
      data-return-to={returns.forceRedirectUrl}
      data-sign-up-return-to={returns.signUpForceRedirectUrl}
      className="flex min-h-[28rem] w-full items-center justify-center p-8 text-center"
    >
      <Text as="span" size="inherit" tone="quiet">
        Clerk’s sign-in (e2e stand-in)
      </Text>
    </Card>
  );
}
