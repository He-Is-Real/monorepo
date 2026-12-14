// What the submit flow keeps in the tab's sessionStorage (components/share/use-draft.ts): a
// person's unsaved text and unresolved submissions, under keys scoped to them (their Clerk user
// id), so nothing of one person's is shown to, or sent as, the next person in the tab.

/** Every key starts `heisreal:share:<owner>:`. */
export const PREFIX = 'heisreal:share:';

/**
 * Each time this tab forgot people's share keys: whose it kept (`keep`, everyone else's gone), or
 * whose alone it forgot (`only`). An answer that arrives after its person was forgotten here
 * writes nothing for them (`stillHere`).
 */
const forgotten: { keep?: string | null; only?: string }[] = [];

/**
 * For work that starts now for `owner` (a read or a save of their draft): whether they are still
 * the one whose keys this tab keeps, asked before the answer writes anything under their keys.
 * Signing out, another person signing in, or their account deleted, since then: false.
 */
export function stillHere(owner: string): () => boolean {
  const since = forgotten.length;
  return () =>
    forgotten
      .slice(since)
      .every((f) =>
        f.only !== undefined ? f.only !== owner : f.keep === owner,
      );
}

/**
 * Forgets everything the submit flow kept in this tab except `owner`'s: everyone's when
 * `owner` is null (nobody is signed in). It doesn't wait to see someone sign out (Clerk's
 * sign-out leaves the page before telling it): whoever is signed in now, or nobody, is enough.
 */
export function forgetShareStorageExcept(owner: string | null) {
  // The same person kept again changes nothing (each share page visit asks).
  if (forgotten.at(-1)?.keep !== owner || forgotten.at(-1)?.only !== undefined)
    forgotten.push({ keep: owner });
  try {
    const store = window.sessionStorage;
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (
        key?.startsWith(PREFIX) &&
        (owner === null || !key.startsWith(`${PREFIX}${owner}:`))
      ) {
        store.removeItem(key);
      }
    }
  } catch {
    // storage blocked: nothing kept to forget
  }
}

/** Forgets what the submit flow kept in this tab for `owner` only (their account was deleted). */
export function forgetShareStorageOf(owner: string) {
  forgotten.push({ only: owner });
  try {
    const store = window.sessionStorage;
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(`${PREFIX}${owner}:`)) store.removeItem(key);
    }
  } catch {
    // storage blocked: nothing kept to forget
  }
}
