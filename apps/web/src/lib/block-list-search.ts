import { personalSession } from './personal-session';
import { isBlockList } from './return-path';

// The Block list's searches wait here, in this tab, while someone signs in or takes an agreement
// step: a blocked person's email or IP address never goes into the address those return to, which
// Clerk is sent (return-path.ts). Without storage only the search is lost.

/** What the Block list keeps in its address: the address to block, and each list's search. */
const PARAMS = ['ip', 'q-emails', 'q-ips'] as const;
const KEY = 'heisreal:block-list-search';
/** How long they wait: long enough to sign in. */
const WAIT_MS = 15 * 60_000;

interface Kept {
  search: string;
  /** When they were put there, in Unix milliseconds. */
  at: number;
  /** Whose they were (Clerk's user id), when known. */
  userId: string | null;
}

/** Who last used the Block list on this page load: they may be signed out by now. */
let lastUser: string | null = null;
const signedInUser = () => {
  const session = personalSession();
  return session.status === 'signed-in' ? session.userId : null;
};

/** On the Block list: keeps its searches in this tab. Call it on the way to sign in or agree. */
export function keepBlockListSearch(): void {
  const { pathname, search } = window.location;
  if (!isBlockList(pathname)) return;
  const here = new URLSearchParams(search);
  const kept = new URLSearchParams(
    PARAMS.flatMap((name) => {
      const value = here.get(name);
      return value ? [[name, value]] : [];
    }),
  );
  // With none, what an earlier step kept stays.
  if (!kept.size) return;
  const item: Kept = {
    search: kept.toString(),
    at: Date.now(),
    userId: signedInUser() ?? lastUser,
  };
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(item));
  } catch {
    // Storage blocked or full.
  }
}

/** Forgets the kept searches, and returns them. */
export function forgetBlockListSearch(): Kept | null {
  try {
    const kept = window.sessionStorage.getItem(KEY);
    if (kept !== null) window.sessionStorage.removeItem(KEY);
    return kept === null ? null : (JSON.parse(kept) as Kept);
  } catch {
    return null; // storage blocked, or not ours
  }
}

/**
 * Back on the Block list, signed in: puts the kept searches in its address, unless it has its own,
 * they waited too long or they were another person's.
 */
export function restoreBlockListSearch(): void {
  lastUser = signedInUser();
  const kept = forgetBlockListSearch();
  const here = new URLSearchParams(window.location.search);
  if (!kept || PARAMS.some((name) => here.has(name))) return;
  if (Date.now() - kept.at > WAIT_MS) return;
  if (kept.userId && kept.userId !== lastUser) return;
  for (const [name, value] of new URLSearchParams(kept.search))
    here.set(name, value);
  window.history.replaceState(null, '', `${window.location.pathname}?${here}`);
}
