// What the submit flow keeps in the tab's sessionStorage (components/share/use-draft.ts): a
// person's unsaved text and unresolved submissions, under keys scoped to them (their Clerk user
// id), so nothing of one person's is shown to, or sent as, the next person in the tab.

/** Every key starts `heisreal:share:<owner>:`. */
export const PREFIX = 'heisreal:share:';

/**
 * Whose share keys this tab keeps now, each with the number it was taken on with: forgetting
 * someone takes them off; taking them on again (the same person signing back in) gives a new
 * number. Only the people kept now are here: nothing of anyone forgotten stays.
 */
const kept = new Map<string, number>();
let taken = 0;

/**
 * What every write under a person's keys carries (`setShareItem`): who it's for, and the number
 * they were kept with when the work that writes started. Take it when a read, a save or a create
 * starts (an answer then writes with it), or just before writing, for a write from typing.
 */
export interface ShareHold {
  readonly owner: string;
  readonly epoch: number | undefined;
}

/** For work starting now for `owner`. */
export const holdOf = (owner: string): ShareHold => ({
  owner,
  epoch: kept.get(owner),
});

/** False once its person was forgotten here since it was taken (signed out, account deleted). */
export const stillHeld = (hold: ShareHold) =>
  hold.epoch !== undefined && kept.get(hold.owner) === hold.epoch;

/**
 * The one way the submit flow writes to this tab's storage: under `hold`'s person's keys only,
 * and nothing once they were forgotten since `hold` was taken. False when refused or blocked.
 */
export function setShareItem(hold: ShareHold, key: string, value: string) {
  if (!stillHeld(hold) || !key.startsWith(`${PREFIX}${hold.owner}:`))
    return false;
  try {
    window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false; // storage blocked or full
  }
}

/**
 * Forgets everything the submit flow kept in this tab except `owner`'s: everyone's when
 * `owner` is null (nobody is signed in). It doesn't wait to see someone sign out (Clerk's
 * sign-out leaves the page before telling it): whoever is signed in now, or nobody, is enough.
 */
export function forgetShareStorageExcept(owner: string | null) {
  // The same person kept again keeps their number (each share page visit asks).
  for (const someone of [...kept.keys()])
    if (someone !== owner) kept.delete(someone);
  if (owner !== null && !kept.has(owner)) kept.set(owner, ++taken);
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
  kept.delete(owner);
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
