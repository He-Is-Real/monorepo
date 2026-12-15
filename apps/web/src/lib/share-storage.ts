// What the submit flow keeps in this tab (components/share/use-draft.ts): a person's unsaved text
// and unresolved submissions, under keys scoped to them (their Clerk user id), so nothing of one
// person's is shown to, or sent as, the next person in the tab. Kept in sessionStorage, or by the
// page itself when the browser refuses it; every read, write and removal goes through here.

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
 * The entries the tab's sessionStorage refused (blocked or full), kept by the page itself: an
 * entry's newest value, or null for one storage wouldn't delete. What is here wins over an older
 * copy in storage. It lasts as long as the page: a full page load starts with none.
 */
const onPage = new Map<string, string | null>();

/** Puts `value` (null: nothing) under `key` in sessionStorage; false when refused. */
function store(key: string, value: string | null): boolean {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false; // storage blocked or full
  }
}

/** Keeps `value` (null: nothing) under `key`: in storage, else on the page. */
function put(key: string, value: string | null) {
  if (store(key, value)) onPage.delete(key);
  else onPage.set(key, value);
}

/** Storage took something: what it refused before may fit now, so it lasts a page load again. */
function retryRefused() {
  for (const [key, value] of onPage) if (store(key, value)) onPage.delete(key);
}

/** The share keys in storage; null when it can't be read. */
function storedKeys(): string[] | null {
  try {
    const { sessionStorage } = window;
    return Array.from({ length: sessionStorage.length }, (_, i) =>
      sessionStorage.key(i),
    ).filter((key): key is string => !!key?.startsWith(PREFIX));
  } catch {
    return null; // storage blocked
  }
}

/**
 * Whose entries were forgotten while storage couldn't be read, so what it held of theirs is
 * still there: deleted before anything else is read or kept once storage works again.
 */
let owed: ((key: string) => boolean)[] = [];
function payOwed() {
  if (owed.length === 0) return;
  const stored = storedKeys();
  if (!stored) return;
  const theirs = owed;
  owed = [];
  // What was kept since is on the page (storage was blocked), and stays there.
  for (const key of stored)
    if (theirs.some((is) => is(key)) && !store(key, null) && !onPage.has(key))
      onPage.set(key, null);
}

/** Forgets every entry whose key `is` says so, in storage and on the page. */
function forget(is: (key: string) => boolean) {
  if (!storedKeys()) owed.push(is);
  for (const key of keys()) if (is(key)) put(key, null);
}

/** Every share key kept now, in storage or on the page. */
function keys(): string[] {
  payOwed();
  const all = new Set(storedKeys());
  for (const [key, value] of onPage)
    if (value === null) all.delete(key);
    else all.add(key);
  return [...all];
}

/**
 * The one way the submit flow keeps something in this tab: under `hold`'s person's keys only,
 * and nothing once they were forgotten since `hold` was taken. When storage refuses it, the page
 * keeps it, and every reader here finds it just the same.
 */
export function setShareItem(hold: ShareHold, key: string, value: string) {
  if (!stillHeld(hold) || !key.startsWith(`${PREFIX}${hold.owner}:`)) return;
  payOwed();
  put(key, value);
  if (!onPage.has(key)) retryRefused();
}

/** What is kept under `key`, as last set; null: nothing. */
export function getShareItem(key: string): string | null {
  payOwed();
  const here = onPage.get(key);
  if (here !== undefined) return here;
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null; // storage blocked
  }
}

/** Whether only the page holds what is kept under `key` (storage refused it): a page load ends it. */
export const onlyOnPage = (key: string): boolean =>
  typeof onPage.get(key) === 'string';

/** Forgets what is kept under `key`; an older copy that storage won't delete is never read. */
export function removeShareItem(key: string) {
  payOwed();
  put(key, null);
  if (!onPage.has(key)) retryRefused();
}

/** The keys of everything kept for `owner`. */
export const shareKeysOf = (owner: string): string[] =>
  keys().filter((key) => key.startsWith(`${PREFIX}${owner}:`));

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
  forget((key) => owner === null || !key.startsWith(`${PREFIX}${owner}:`));
}

/** Forgets what the submit flow kept in this tab for `owner` only (their account was deleted). */
export function forgetShareStorageOf(owner: string) {
  kept.delete(owner);
  forget((key) => key.startsWith(`${PREFIX}${owner}:`));
}
