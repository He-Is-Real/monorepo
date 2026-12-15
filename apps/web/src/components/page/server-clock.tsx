'use client';

import { useLayoutEffect } from 'react';
import { pageSentAt } from '@/lib/server-clock';

/**
 * Tells the browser the time by our server's clock (lib/server-clock.ts): the root layout renders
 * it for each request, before everything that asks. Shows nothing.
 */
export function ServerClock({ at }: { at: number }) {
  useLayoutEffect(() => pageSentAt(at), [at]);
  return null;
}
