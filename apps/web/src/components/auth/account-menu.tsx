'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Popover } from 'radix-ui';
import { type ReactElement, type ReactNode, useState } from 'react';
import { Button, Icon, PopoverPanel, Text } from '@heisreal/web-ui';
import { SiteLink } from '@/components/nav/site-link';
import { isWide, useWidthChange } from '@/components/nav/width-change';
import { keepBlockListSearch } from '@/lib/block-list-search';
import { signInHref } from '@/lib/return-path';

/** The signed-in person, as the header shows them. */
export interface SignedInPerson {
  name: string;
  shortName: string;
  /** Wraps the "Sign out" button (Clerk's SignOutButton in the app), keeping its own `onClick`. */
  signOut: (button: ReactElement<{ onClick?: () => void }>) => ReactNode;
}

/** What the header knows about who is looking. `none`: the site has no sign-in. */
export type HeaderAccount =
  | { status: 'none' | 'loading' | 'signed-out' }
  | ({ status: 'signed-in' } & SignedInPerson);

/** The person's own pages, for the account menu and the phone menu (REQ-PRO-046). */
export const ACCOUNT_LINKS: {
  href: string;
  label: string;
  icon: (className: string) => ReactNode;
}[] = [
  {
    href: '/my-submissions',
    label: 'My submissions',
    icon: (className) => <Icon name="document" className={className} />,
  },
  {
    href: '/account',
    label: 'My profile',
    icon: (className) => (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={`${className} shrink-0 fill-none stroke-current`}
        strokeWidth="2"
        strokeLinecap="round"
      >
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
      </svg>
    ),
  },
];

/* eslint-disable @heisreal/web-ui/no-text-look -- the header's account menu keeps its own look
   (round 3: the site's menus and footer keep their own links, one component each). */

/**
 * The person's letter in its circle; no name (not known yet) leaves the circle empty.
 * The letter is drawn, not written (WCAG 2.5.3, label in name): as text it would make the visible
 * words "B Bartholomew", which the spoken name "Account: Bartholomew …" doesn't contain.
 */
export function Avatar({ name }: { name?: string }) {
  const initial =
    name === undefined ? '' : ([...name.trim()][0]?.toUpperCase() ?? '?');
  return (
    <span
      aria-hidden="true"
      data-initial={initial}
      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground before:content-[attr(data-initial)]"
    />
  );
}

/**
 * What a signed-in person sees in the header from 640 px (phones have it all in one menu,
 * site-nav.tsx), from the design (authenticated/home-signed-in: avatar, first name, ▾): a compact
 * button no wider than the header's account slot (header-end.tsx), so it never pushes the header
 * onto a second row; the first name truncates to fit. Its end padding reaches past the header's
 * content edge (`-mr-3`), so the ▾ itself ends where the row does. It opens a panel with the
 * full name, the account links and Sign out. A chosen link closes it, and focus goes back to its button.
 */
export function AccountPopover({ name, shortName, signOut }: SignedInPerson) {
  const [open, setOpen] = useState(false);
  useWidthChange(open, () => setOpen(false));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={`Account: ${name}`}
        className="inline-flex -mr-3 min-h-11 min-w-11 max-w-[calc(100%+0.75rem)] items-center justify-center gap-2 rounded-lg pr-2 pl-1 text-sm text-secondary-text transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent"
      >
        <Avatar name={name} />
        <span
          aria-hidden="true"
          className="min-w-0 truncate font-medium text-foreground"
        >
          {shortName}
        </span>
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="size-4 shrink-0 fill-none stroke-current"
          strokeWidth="2"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </Popover.Trigger>
      {/* Hidden too when the window becomes a phone's while it is open. */}
      <PopoverPanel
        aria-label="Account"
        className="p-4 max-sm:hidden"
        onCloseAutoFocus={(e) => {
          // Closed because the window became a phone's: its button is hidden, the menu's isn't.
          if (isWide()) return;
          e.preventDefault();
          document
            .querySelector<HTMLElement>('[data-mobile-nav] button')
            ?.focus();
        }}
      >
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
        <div className="mb-2">
          {ACCOUNT_LINKS.map((l) => (
            <SiteLink
              key={l.href}
              href={l.href}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {l.icon('size-4')}
              {l.label}
            </SiteLink>
          ))}
        </div>
        {signOut(
          <Button variant="outline" className="w-full">
            Sign out
          </Button>,
        )}
      </PopoverPanel>
    </Popover.Root>
  );
}
/* eslint-enable @heisreal/web-ui/no-text-look */

/**
 * "Sign in": a link to the sign-in page, which returns the person to this page afterwards. In the
 * two-row header it fills the account slot (header-end.tsx), so it ends where the row does.
 * `held`: there but not shown or reachable, keeping its exact room at any text size until the
 * page knows that nobody is signed in.
 */
export function SignInLink({ held = false }: { held?: boolean }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  return (
    <div
      className={`flex min-w-0 justify-end sm:@min-[calc(34.5rem+60px)]:w-full xl:@min-[78rem]:w-auto${held ? ' invisible' : ''}`}
    >
      <Button
        asChild
        className="px-4 sm:@min-[calc(34.5rem+60px)]:w-full xl:@min-[78rem]:w-auto"
      >
        <a
          href={signInHref(`${pathname}${search ? `?${search}` : ''}`)}
          onClick={keepBlockListSearch}
        >
          Sign in
        </a>
      </Button>
    </div>
  );
}
