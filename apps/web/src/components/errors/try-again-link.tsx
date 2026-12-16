'use client';

import { Button } from '@heisreal/web-ui';
import { useRouter } from 'next/navigation';

/**
 * *Try again* for a page our server couldn't make: a plain link to the page (`href`), so it works
 * without JavaScript. With it, the server makes the page again in place, so nothing only this page
 * holds is lost (a story's words not saved yet, REQ-SAV-008).
 */
export function TryAgainLink({ href }: { href: string }) {
  const router = useRouter();
  return (
    <Button asChild>
      <a
        href={href}
        onClick={(e) => {
          // Opening it in a new tab or window stays the browser's.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          router.refresh();
        }}
      >
        Try again
      </a>
    </Button>
  );
}
