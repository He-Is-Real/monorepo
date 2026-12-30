'use client';

import { usePathname } from 'next/navigation';
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { isStaffPath, useStaffNavLinks } from '@/components/admin/admin-access';
import {
  ACCOUNT_LINKS,
  Avatar,
  type HeaderAccount,
} from '@/components/auth/account-menu';
import { useWidthChange } from '@/components/nav/width-change';
import { SiteLink } from '@/components/nav/site-link';
import { Button, Icon, Text } from '@heisreal/web-ui';

// The site's sections (mockups' nav). The static pages are M1 step 6b-2; Donate shows Stripe's
// Buy Buttons where they're set (M4), otherwise a placeholder. "Impact" from the mockups waits
// for real figures. "Share your story" leads to the submit flow (M2 plan PR 4).
export const NAV_LINKS = [
  { href: '/stories', label: 'Stories' },
  { href: '/about', label: 'About' },
  { href: '/faqs', label: 'FAQs' },
  { href: '/greatest-story', label: 'Greatest Story' },
  { href: '/contact', label: 'Contact' },
  { href: '/donate', label: 'Donate' },
] as const;
export const SHARE_HREF = '/share';

const isCurrent = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

// The site menu keeps its own links (web-library-round3.html: the menus and footer keep theirs).
/* eslint-disable @heisreal/web-ui/no-text-look -- the site menu's own links and menu button, kept by decision (round 3) */
const DESKTOP_LINK =
  'relative inline-flex min-h-11 min-w-11 items-center justify-center text-sm font-medium text-secondary-text after:absolute after:inset-x-0 after:bottom-2 after:h-0.5 after:origin-left after:scale-x-0 after:bg-brand after:transition-transform hover:text-foreground hover:after:scale-x-100 aria-[current=page]:text-foreground aria-[current=page]:after:scale-x-100 motion-reduce:after:transition-none';
const MENU_LINK =
  'flex min-h-12 items-center text-lg text-secondary-text hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground';
/* eslint-enable @heisreal/web-ui/no-text-look */

/** The main navigation: one row on desktops, a second header row from 640 px. */
export function NavLinks({ className = '' }: { className?: string }) {
  const pathname = usePathname() ?? '/';
  // Staff see one "Admin" link after the public links, in the same row and style, once their
  // role is known (Joel, 2026-11-14; one link in the bar, Joel 2026-11-20). In the two-row header
  // its room is kept free for everyone, so nothing moves when it arrives (REQ-LOOK-053).
  const { links: staff, known } = useStaffNavLinks();
  return (
    <nav
      aria-label="Main navigation"
      className={className}
      data-role-known={known ? '' : undefined}
    >
      <ul
        // In their own row the public links are the grid's middle column (site-header.tsx). Beside
        // the logo, the links line up at its end; they wrap rather than run over it.
        className="relative col-start-2 flex flex-wrap items-center justify-center gap-x-6 gap-y-0 @min-[47rem]:gap-x-9 xl:@min-[78rem]:justify-end xl:@min-[78rem]:gap-x-7"
      >
        {NAV_LINKS.map((l) => (
          <li key={l.href}>
            <SiteLink
              href={l.href}
              aria-current={isCurrent(pathname, l.href) ? 'page' : undefined}
              className={DESKTOP_LINK}
            >
              {l.label}
            </SiteLink>
          </li>
        ))}
        {staff.map((l) => (
          // In the two-row header "Admin" sits in the grid's last column, on the public links' last
          // line; beside the logo it is one more link in the row.
          <li
            key={l.href}
            className="absolute bottom-0 left-full ml-6 whitespace-nowrap @min-[47rem]:ml-9 xl:@min-[78rem]:static xl:@min-[78rem]:ml-0"
          >
            <SiteLink
              href={l.href}
              data-staff-link=""
              aria-current={isStaffPath(pathname) ? 'page' : undefined}
              className={DESKTOP_LINK}
            >
              {l.label}
            </SiteLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const MENU_BUTTON =
  // eslint-disable-next-line @heisreal/web-ui/no-text-look -- the menu button's icon colour, part of the site menu kept by decision (round 3)
  'inline-flex size-11 items-center justify-center rounded-md text-secondary-text hover:text-foreground';
/** A signed-in person's menu button: the menu lines, then their letter, in one outlined pill. */
const ONE_BUTTON =
  // eslint-disable-next-line @heisreal/web-ui/no-text-look -- as MENU_BUTTON
  'inline-flex min-h-11 items-center gap-2 rounded-full border pr-1.5 pl-3 text-foreground hover:border-brand';
const ONE_BUTTON_EDGE = {
  shut: 'border-border-hover bg-card',
  open: 'border-brand bg-accent',
};
const buttonLook = (oneButton: boolean, open: boolean) =>
  oneButton
    ? `${ONE_BUTTON} ${ONE_BUTTON_EDGE[open ? 'open' : 'shut']}`
    : MENU_BUTTON;
const MENU_ITEMS = 'button, a[href]';
// As tall as the screen has room for under the header (`--menu-top`, set below; the header's usual
// height without JavaScript), then it scrolls. A swipe past its end stays in it, so the button never
// scrolls away. On a screen the header nearly fills it keeps 120 px, and the page scrolls to the rest.
const PANEL =
  'absolute inset-x-0 top-full z-40 max-h-[max(120px,calc(100dvh-var(--menu-top,4rem)))] overflow-y-auto overscroll-contain border-b border-border bg-background px-4 pb-6 shadow-lg';

/** What the menu button holds: its name, the lines (a cross while open) and the person's letter. */
function ButtonFace({
  account,
  oneButton,
  open,
}: MobileNavProps & { open: boolean }) {
  const name = account.status === 'signed-in' ? account.name : undefined;
  return (
    <>
      <span className="sr-only">
        {name === undefined ? 'Menu' : `Menu and account: ${name}`}
      </span>
      <MenuIcon open={open} className={oneButton ? 'size-5' : 'size-6'} />
      {oneButton && <Avatar name={name} />}
    </>
  );
}

function MenuIcon({ open, className }: { open: boolean; className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`${className} fill-none stroke-current`}
      strokeWidth="2"
      strokeLinecap="round"
    >
      {open ? (
        <path d="M6 6l12 12M18 6L6 18" />
      ) : (
        <path d="M3 6h18M3 12h18M3 18h18" />
      )}
    </svg>
  );
}

/**
 * Whose account it is, and their own pages. Until the page knows who is looking (`held`), it only
 * keeps its room, unseen and out of reach, so the links under it don't move.
 */
function MenuAccount({
  name,
  held,
  pathname,
  onLink,
}: {
  name?: string;
  held: boolean;
  pathname: string;
  onLink?: () => void;
}) {
  return (
    <div className={held ? 'invisible' : undefined}>
      <div className="flex items-center gap-3 border-b border-border py-2.5">
        <Avatar name={name} />
        <Text
          size="small"
          tone="quiet"
          className="min-w-0 [overflow-wrap:anywhere]"
        >
          Signed in as{' '}
          <Text as="span" tone="normal" weight="bold" className="block">
            {name ?? '\u00a0'}
          </Text>
        </Text>
      </div>
      <nav aria-label="Account">
        <ul>
          {ACCOUNT_LINKS.map((l) => (
            <li key={l.href} className="border-b border-border">
              <SiteLink
                href={l.href}
                onClick={onLink}
                aria-current={isCurrent(pathname, l.href) ? 'page' : undefined}
                className={`${MENU_LINK} gap-3`}
              >
                {l.icon('size-5')}
                {l.label}
              </SiteLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

/**
 * The menu: a signed-in person's account, the site's links, "Share your story" and Sign out.
 * `onLink` runs when any of them is chosen.
 */
function MenuContents({
  account,
  oneButton,
  pathname,
  onLink,
}: MobileNavProps & { pathname: string; onLink?: () => void }) {
  const { links: staff, known } = useStaffNavLinks();
  const person = account.status === 'signed-in' ? account : undefined;
  const signOut = (
    <Button
      variant="outline"
      className={`mt-2.5 w-full${person ? '' : ' invisible'}`}
      onClick={onLink}
    >
      <Icon name="sign-out" />
      Sign out
    </Button>
  );
  return (
    <>
      {oneButton && (
        <MenuAccount
          name={person?.name}
          held={!person}
          pathname={pathname}
          onLink={onLink}
        />
      )}
      <nav aria-label="Menu" data-role-known={known ? '' : undefined}>
        <ul className={oneButton ? 'mt-4 border-t border-border' : undefined}>
          {NAV_LINKS.map((l) => (
            <li key={l.href} className="border-b border-border">
              <SiteLink
                href={l.href}
                onClick={onLink}
                aria-current={isCurrent(pathname, l.href) ? 'page' : undefined}
                className={MENU_LINK}
              >
                {l.label}
              </SiteLink>
            </li>
          ))}
          {staff.map((l, i) => (
            <li
              key={l.href}
              data-staff-link=""
              className={`border-b border-border${i === 0 ? ' mt-4 border-t' : ''}`}
            >
              <SiteLink
                href={l.href}
                onClick={onLink}
                aria-current={isStaffPath(pathname) ? 'page' : undefined}
                className={MENU_LINK}
              >
                {l.label}
              </SiteLink>
            </li>
          ))}
        </ul>
      </nav>
      <Button asChild className="mt-6 w-full">
        <SiteLink href={SHARE_HREF} onClick={onLink}>
          Share your story
        </SiteLink>
      </Button>
      {oneButton && (person ? person.signOut(signOut) : signOut)}
    </>
  );
}

interface MobileNavProps {
  account: HeaderAccount;
  /** The button holds the person's letter and the menu their account (header-end.tsx). */
  oneButton: boolean;
}

/** The items in `menu` that focus can reach, in order. */
const reachable = (menu: Element, items: string) =>
  Array.from(menu.querySelectorAll<HTMLElement>(items)).filter(
    (el) => getComputedStyle(el).visibility !== 'hidden',
  );

/**
 * Phones (below 640 px): one menu button and one menu, in a panel under the header: the site's
 * links, and a signed-in person's account (PH1). In the
 * server's HTML (and so for visitors without JavaScript) it's a disclosure the browser opens
 * by itself; once React runs, the button below takes over, with its focus handling and Escape.
 * Both are the same size, so nothing moves when it swaps, and the button's menu starts as the
 * visitor left the disclosure: open if they opened it, focus on the item it was on.
 */
export function MobileNav({ account, oneButton }: MobileNavProps) {
  const [upgraded, setUpgraded] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  // The item focused in the disclosure when it was swapped, if any: the address of its link (the
  // account's links may arrive with the swap, so not its place in the list), or null for "Menu".
  const focusedItem = useRef<string | null | undefined>(undefined);
  const pathname = usePathname() ?? '/';
  const [open, setOpen] = useState(false);
  const [shownFor, setShownFor] = useState(pathname);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  // A new page closes the menu (adjusting state while rendering, not in an effect).
  if (shownFor !== pathname) {
    setShownFor(pathname);
    setOpen(false);
  }

  const wrapper = useRef<HTMLDivElement>(null);

  // The disclosure being swapped out, until the swap is on screen.
  const swapped = useRef<HTMLDetailsElement | null>(null);

  // Once React runs: swap in the button's menu, open if the disclosure was open.
  useEffect(() => {
    const disclosure = details.current;
    if (!disclosure) return;
    const focused = document.activeElement;
    if (focused && disclosure.contains(focused))
      focusedItem.current = focused.getAttribute('href');
    setOpen(disclosure.open);
    swapped.current = disclosure;
    setUpgraded(true);
  }, []);

  // The swap renders a moment after the read above: a tap in between opened or shut the
  // disclosure now gone, so the menu follows it once more, before the next paint.
  useLayoutEffect(() => {
    if (!upgraded || !swapped.current) return;
    setOpen(swapped.current.open);
    swapped.current = null;
  }, [upgraded]);

  // Focus goes back to the item it was on (the swap removed it), before the next paint.
  useLayoutEffect(() => {
    if (!upgraded || focusedItem.current === undefined || !wrapper.current)
      return;
    const href = focusedItem.current;
    reachable(wrapper.current, MENU_ITEMS)
      .find((el) => el.getAttribute('href') === href)
      ?.focus();
    focusedItem.current = undefined;
  }, [upgraded]);

  // The panel ends where the screen does, whatever height the header has (large text, a rotated
  // phone): how far down the page it starts, for PANEL.
  useLayoutEffect(() => {
    const menu = panel.current;
    const header = menu?.closest('header');
    if (!open || !menu || !header) return;
    const measure = () =>
      menu.style.setProperty(
        '--menu-top',
        `${header.getBoundingClientRect().bottom + window.scrollY}px`,
      );
    measure();
    // Opened again: from the top, not where it was left (unless focus is on an item in it).
    if (!menu.contains(document.activeElement)) menu.scrollTop = 0;
    const watch = new ResizeObserver(measure);
    watch.observe(header);
    return () => watch.disconnect();
  }, [open]);

  // Any link in the menu closes it (Sign out too), also one to the page already open (same pathname, so the
  // pathname check above can't), and focus goes back to the menu button.
  const closeAfterLink = () => {
    setOpen(false);
    button.current?.focus();
  };

  // The window became wider than a phone's (a phone turned sideways): the menu closes, and focus
  // in it goes on to the account, or to "Sign in".
  useWidthChange(open, () => {
    const header = wrapper.current?.closest('header');
    // The browser may already have dropped focus to the page, as the menu is hidden by now.
    const at = document.activeElement;
    const focused = at === document.body || wrapper.current?.contains(at);
    setOpen(false);
    if (focused)
      header
        ?.querySelector<HTMLElement>('[data-account-slot] :is(button, a[href])')
        ?.focus();
  });

  // While open, Escape closes the menu wherever focus is, and gives focus back to the button.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // While open, Tab stays in the menu (the panel covers the page): it wraps from the last link
  // to the button and back.
  const keepFocusInside = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !open || !wrapper.current) return;
    const items = reachable(wrapper.current, MENU_ITEMS);
    const first = items[0];
    const last = items.at(-1);
    if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    }
  };

  if (!upgraded)
    return (
      <details ref={details} data-mobile-nav="" className="sm:hidden">
        <summary
          className={`${buttonLook(oneButton, false)} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
        >
          <ButtonFace account={account} oneButton={oneButton} open={false} />
        </summary>
        <div className={PANEL}>
          <MenuContents
            account={account}
            oneButton={oneButton}
            pathname={pathname}
          />
        </div>
      </details>
    );

  return (
    <div
      ref={wrapper}
      data-mobile-nav=""
      className="sm:hidden"
      onKeyDown={keepFocusInside}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className={buttonLook(oneButton, open)}
      >
        <ButtonFace account={account} oneButton={oneButton} open={open} />
      </button>
      <div id={id} ref={panel} hidden={!open} className={PANEL}>
        <MenuContents
          account={account}
          oneButton={oneButton}
          pathname={pathname}
          onLink={closeAfterLink}
        />
      </div>
    </div>
  );
}
