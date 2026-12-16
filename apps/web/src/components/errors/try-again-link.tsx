'use client';

import { Button } from '@heisreal/web-ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { TRY_AGAIN_LATER } from '@/lib/try-again-later';

/**
 * *Try again* for a page our server couldn't make: a plain link to the page (`href`), so it works
 * without JavaScript. With it, the server makes the page again in place, so nothing only this page
 * holds is lost (a story's words not saved yet, REQ-SAV-008).
 *
 * A try that fails leaves the same message on screen, which says nothing to a screen reader, so a
 * hidden alert says it (REQ-LOOK-046): emptied as each try starts, so the same words are a change
 * every time. One that works takes this link away, and Next announces the page's title.
 */
export function TryAgainLink({ href }: { href: string }) {
  const router = useRouter();
  const [trying, startTry] = useTransition();
  const [tried, setTried] = useState(false);
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (tried) setSaid(trying ? '' : TRY_AGAIN_LATER);
  }, [tried, trying]);
  return (
    <>
      <Button asChild>
        <a
          href={href}
          onClick={(e) => {
            // Opening it in a new tab or window stays the browser's.
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            startTry(() => {
              setTried(true); // takes effect once the first try has ended
              router.refresh();
            });
          }}
        >
          Try again
        </a>
      </Button>
      <span role="alert" data-tried-again="" className="sr-only">
        {said}
      </span>
    </>
  );
}
