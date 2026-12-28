'use client';

import Link from 'next/link';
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
import { Button } from '@heisreal/web-ui';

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
  // role is known (Joel, 2026-11-14; one link in the bar, Joel 2026-11-20). Only where the row
  // genuinely has no room for it (large text) does it wrap under them, rather than squeezing
  // every link's words onto two lines.
  const { links: staff, known } = useStaffNavLinks();
  return (
    <nav
      aria-label="Main navigation"
      className={className}
      data-role-known={known ? '' : undefined}
    >
      <ul
        // In their own row the public links are centred. Beside the logo (site-header.tsx), the
        // links line up at its end; they wrap rather than run over it.
        className="relative mx-auto flex w-fit flex-wrap items-center justify-center gap-x-6 gap-y-0 @min-[47rem]:gap-x-9 xl:@min-[78rem]:mx-0 xl:@min-[78rem]:w-auto xl:@min-[78rem]:justify-end xl:@min-[78rem]:gap-x-7"
      >
        {NAV_LINKS.map((l) => (
          <li key={l.href}>
            <Link
              href={l.href}
              aria-current={isCurrent(pathname, l.href) ? 'page' : undefined}
              className={DESKTOP_LINK}
            >
              {l.label}
            </Link>
          </li>
        ))}
        {staff.map((l) => (
          // In a row of their own with room for all (39 rem: 640 px less a scrollbar), "Admin" hangs
          // off the end of the centred public links, so they don't move when it arrives. With large
          // text it wraps with them; beside the logo it is one more link in the row.
          <li
            key={l.href}
            className="whitespace-nowrap @min-[39rem]:absolute @min-[39rem]:left-full @min-[39rem]:ml-6 @min-[47rem]:ml-9 xl:@min-[78rem]:static xl:@min-[78rem]:ml-0"
          >
            <Link
              href={l.href}
              data-staff-link=""
              aria-current={isStaffPath(pathname) ? 'page' : undefined}
              className={DESKTOP_LINK}
            >
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const MENU_BUTTON =
  // eslint-disable-next-line @heisreal/web-ui/no-text-look -- the menu button's icon colour, part of the site menu kept by decision (round 3)
  'inline-flex size-11 items-center justify-center rounded-md text-secondary-text hover:text-foreground';
// The menu's focusable items, in order: the disclosure's and the button's are the same list.
const DISCLOSURE_ITEMS = 'summary, a[href]';
const MENU_ITEMS = 'button, a[href]';
const PANEL =
  'absolute inset-x-0 top-full z-40 border-b border-border bg-background px-4 pb-6 shadow-lg';

function MenuIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-6 fill-none stroke-current"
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

/** The menu's links and its "Share your story" button. */
function MenuLinks({
  pathname,
  onLink,
}: {
  pathname: string;
  onLink?: () => void;
}) {
  const { links: staff, known } = useStaffNavLinks();
  return (
    <>
      <nav aria-label="Menu" data-role-known={known ? '' : undefined}>
        <ul>
          {NAV_LINKS.map((l) => (
            <li key={l.href} className="border-b border-border">
              <Link
                href={l.href}
                onClick={onLink}
                aria-current={isCurrent(pathname, l.href) ? 'page' : undefined}
                className={MENU_LINK}
              >
                {l.label}
              </Link>
            </li>
          ))}
          {staff.map((l, i) => (
            <li
              key={l.href}
              data-staff-link=""
              className={`border-b border-border${i === 0 ? ' mt-4 border-t' : ''}`}
            >
              <Link
                href={l.href}
                onClick={onLink}
                aria-current={isStaffPath(pathname) ? 'page' : undefined}
                className={MENU_LINK}
              >
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Button asChild className="mt-6 w-full">
        <Link href={SHARE_HREF} onClick={onLink}>
          Share your story
        </Link>
      </Button>
    </>
  );
}

/**
 * Phones (below 640 px): a menu button and the links in a panel under the header. In the
 * server's HTML (and so for visitors without JavaScript) it's a disclosure the browser opens
 * by itself; once React runs, the button below takes over, with its focus handling and Escape.
 * Both are the same size, so nothing moves when it swaps, and the button's menu starts as the
 * visitor left the disclosure: open if they opened it, focus on the item it was on.
 */
export function MobileNav() {
  const [upgraded, setUpgraded] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  // The item focused in the disclosure when it was swapped (its place in the list), if any.
  const focusedItem = useRef(-1);
  const pathname = usePathname() ?? '/';
  const [open, setOpen] = useState(false);
  const [shownFor, setShownFor] = useState(pathname);
  const button = useRef<HTMLButtonElement>(null);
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
    focusedItem.current = Array.from(
      disclosure.querySelectorAll(DISCLOSURE_ITEMS),
    ).indexOf(document.activeElement as Element);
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
    if (!upgraded || focusedItem.current < 0) return;
    wrapper.current
      ?.querySelectorAll<HTMLElement>(MENU_ITEMS)
      [focusedItem.current]?.focus();
    focusedItem.current = -1;
  }, [upgraded]);

  // Any link in the menu closes it, also one to the page already open (same pathname, so the
  // pathname check above can't), and focus goes back to the menu button.
  const closeAfterLink = () => {
    setOpen(false);
    button.current?.focus();
  };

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
    const items = Array.from(
      wrapper.current.querySelectorAll<HTMLElement>(MENU_ITEMS),
    );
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
          className={`${MENU_BUTTON} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
        >
          <span className="sr-only">Menu</span>
          <MenuIcon open={false} />
        </summary>
        <div className={PANEL}>
          <MenuLinks pathname={pathname} />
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
        className={MENU_BUTTON}
      >
        <span className="sr-only">Menu</span>
        <MenuIcon open={open} />
      </button>
      <div id={id} hidden={!open} className={PANEL}>
        <MenuLinks pathname={pathname} onLink={closeAfterLink} />
      </div>
    </div>
  );
}
