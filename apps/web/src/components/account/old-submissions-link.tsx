'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Old links to the stories on My profile (`/account#my-submissions`) go on to their own page.
 * Done in the browser: the part after `#` never reaches our server.
 */
export function OldSubmissionsLink() {
  const router = useRouter();
  useEffect(() => {
    if (window.location.hash === '#my-submissions')
      router.replace('/my-submissions');
  }, [router]);
  return null;
}
