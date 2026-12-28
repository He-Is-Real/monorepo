'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ComponentProps } from 'react';

/** The pages worth fetching for everyone who sees a link to them (REQ-LIM-032). */
const FETCHED_IN_VIEW = ['/stories', '/share'];

/**
 * A link of the site's menus and footer. Next's Link fetches a page ahead as soon as its link
 * comes into view, and each fetch counts as two requests towards the visitor's page limit
 * (proxy.ts), so here only Stories and Share do that. Any other page is fetched once someone
 * points at its link, reaches it with the keyboard or starts to tap it.
 *
 * `prefetch={false}` switches off Link's own fetch on hover and touch too, so the router is asked
 * for the same fetch here; a page it already holds is not fetched again.
 */
export function SiteLink({
  href,
  ...props
}: Omit<
  ComponentProps<typeof Link>,
  'href' | 'prefetch' | 'onMouseEnter' | 'onFocus' | 'onTouchStart'
> & { href: string }) {
  const router = useRouter();
  if (FETCHED_IN_VIEW.includes(href)) return <Link {...props} href={href} />;
  const fetchPage = () => router.prefetch(href);
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onMouseEnter={fetchPage}
      onFocus={fetchPage}
      onTouchStart={fetchPage}
    />
  );
}
