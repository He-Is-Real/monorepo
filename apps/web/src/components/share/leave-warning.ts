'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { goToTermsInPage } from '@/components/consent/consent-prompts';
import type { ApiUser } from '@/lib/api-user';
import { getShareItem, onlyOnPage, shareKeysOf } from '@/lib/share-storage';
import { onSendNow, sendNow, startAfresh, tried } from './draft-retry';
import { onLeftBehind, track, underway } from './draft-sends';
import { type Sent, sendKept } from './draft-unsent';
import { dirty, type Stored } from './draft-storage';
import { shareApi } from './share-api';

/**
 * Words not yet saved, on every page of the site (REQ-SAV-007, REQ-SAV-008; DH12, DH13): the
 * signed-in person's words our server doesn't have are any draft's not yet saved (just typed,
 * offline, a failed save, a change asked to reload, a draft put away by "Share my …") and the
 * words under "Your unsaved changes" (REQ-SAV-006), never saved, until Discard or the story is
 * sent. While there are any, closing the tab, reloading or typing another address brings the
 * browser's own "Leave site?" question; no words of our own (browsers show only theirs). Moving
 * between the site's pages stays in the page and Back is left alone: neither asks.
 *
 * When the browser is back online, when a failed save's next try is due (draft-retry.ts), and when
 * a page opens with words not tried yet, on any page, each kept draft is sent by itself with the usual
 * save (`sendKept`: its version, never overwriting; a story not created yet is created, once);
 * one changed elsewhere stays kept, and the share page asks to reload when it is carried on. The
 * draft the share flow has open is its own to send (draft-online.ts), and every save of a draft
 * is the only one under way (draft-sends.ts), so nothing is sent twice.
 */

/**
 * Set while the page itself takes the person to another one that brings them back (the terms). If
 * the browser has to load that page in full, words in the tab's storage are still there after it,
 * so only words the page alone holds bring the question.
 */
let onPurpose = false;
/**
 * Who the header says is signed in now. A send of kept words goes on while they still are, even
 * when the header's control is put on the page again as the person moves between pages.
 */
let signedIn: string | null = null;

/** The draft each share flow on the page has open (null: a story not created yet). */
const openInShare = new Map<object, string | null>();
const isOpenInShare = (id: string | null) =>
  [...openInShare.values()].includes(id);

/** To the terms of use's own page, which brings the person back to this draft: nothing is asked. */
export function toTermsKeepingWords() {
  onPurpose = true;
  goToTermsInPage();
}

/** Whether what's kept under `key` holds words the server hasn't got (or never will). */
function unsavedIn(key: string, value: unknown): boolean {
  // "Your unsaved changes" (draft-kept.ts): a list of words, never saved by themselves.
  if (key.includes(':kept:')) return Array.isArray(value) && value.length > 0;
  return isDirtyDraft(value);
}

/** A draft's copy (draft-storage.ts) with something the server hasn't got. */
function isDirtyDraft(value: unknown): value is Stored {
  const s = value as Partial<Stored> | null;
  return (
    !!s &&
    typeof s.local === 'object' &&
    typeof s.saved === 'object' &&
    dirty(s as Stored)
  );
}

/** Each of `owner`'s kept entries in this tab: its key and what it holds. */
function* keptOf(owner: string): Generator<[string, unknown]> {
  for (const key of shareKeysOf(owner))
    yield [key, JSON.parse(getShareItem(key) ?? 'null')];
}

/** Whether `owner` has words in this tab the server hasn't got (of the entries `which` names). */
export function unsavedWords(
  owner: string,
  which: (key: string) => boolean = () => true,
): boolean {
  try {
    for (const [key, value] of keptOf(owner))
      if (which(key) && unsavedIn(key, value)) return true;
  } catch {
    // garbled: nothing known to be unsaved
  }
  return false;
}

/** `owner`'s drafts kept in this tab with changes the server hasn't got (null: not created yet). */
function draftsToSend(owner: string): (string | null)[] {
  const ids: (string | null)[] = [];
  try {
    for (const [, value] of keptOf(owner))
      if (isDirtyDraft(value)) ids.push(value.draftId);
  } catch {
    // garbled: nothing to send
  }
  return ids;
}

/** The share flow has draft `draftId` open: its own resend sends it when back online. */
export function useShareOpen(draftId: string | null) {
  const me = useRef({}).current;
  useEffect(() => {
    openInShare.set(me, draftId);
    return () => {
      openInShare.delete(me);
    };
  }, [me, draftId]);
}

/**
 * Sends `owner`'s kept draft `id` as that draft's only save (draft-sends.ts), unless the share
 * flow has it open. `afresh`: as the first of a new set of tries (draft-retry.ts).
 */
async function sendOne(
  api: ApiUser,
  owner: string,
  id: string | null,
  alive: { current: boolean },
  afresh: boolean,
) {
  if (!alive.current || isOpenInShare(id)) return;
  // Already being saved (an earlier "online", the share page's save, the notice's Try
  // again): this one waits for it. If it then failed while the browser is online again (this
  // reconnect came during it), this one sends what is still kept; refused as changed
  // elsewhere, it stays for the share page.
  const under = underway(owner, id);
  const ended = under
    ? await under.then(
        (r) => r,
        () => null,
      )
    : null;
  if ((ended as Sent | null)?.outcome === 'changed') return;
  if (!alive.current || !navigator.onLine || underway(owner, id)) return;
  if (afresh) startAfresh(owner, id);
  // A failure leaves that draft kept, for the next time.
  await track(owner, id, sendKept(shareApi(api), owner, id, alive)).catch(
    () => undefined,
  );
}

/** Back online: `owner`'s kept drafts, one at a time, each with a new set of tries. */
async function sendAll(
  api: ApiUser,
  owner: string,
  alive: { current: boolean },
) {
  const ids = draftsToSend(owner);
  // None's next try goes beside these.
  for (const id of ids) if (!isOpenInShare(id)) startAfresh(owner, id);
  for (const id of ids) await sendOne(api, owner, id, alive, true);
}

/** Sends at once `owner`'s words not tried yet since they were typed, or since the page loaded. */
async function sendUntried(owner: string, alive: { current: boolean }) {
  for (const id of draftsToSend(owner)) {
    await underway(owner, id)?.catch(() => undefined);
    if (alive.current && navigator.onLine && !tried(owner, id))
      sendNow(owner, id);
  }
}

/**
 * On every page, for the person signed in (`owner`, as the share flow names them, with `api`):
 * the browser's question while words aren't saved, and sending kept drafts when back online.
 */
export function useKeptWords(
  owner: string | null | undefined,
  api: ApiUser | null,
) {
  // There (or anywhere else): the next question is asked as usual.
  const pathname = usePathname();
  useEffect(() => {
    onPurpose = false;
  }, [pathname]);
  useEffect(() => {
    // Not known yet (still loading): what was known stands.
    if (owner === undefined) return;
    signedIn = owner;
    if (!owner) return;
    onPurpose = false;
    // Gone only once someone else, or nobody, is signed in (not when this control is remounted).
    const alive = {
      get current() {
        return signedIn === owner;
      },
    };
    const ask = (e: BeforeUnloadEvent) => {
      if (!unsavedWords(owner, onPurpose ? onlyOnPage : undefined)) return;
      onPurpose = false; // stayed: closing asks as usual
      e.preventDefault();
      e.returnValue = '';
    };
    const online = () => {
      if (api) void sendAll(api, owner, alive);
    };
    const stopSending = onSendNow((who, id) => {
      if (who === owner && api) void sendOne(api, owner, id, alive, false);
    });
    // Back from the page loaded on purpose (the browser's back-forward cache): ask again.
    const back = () => {
      onPurpose = false;
    };
    // A share page's save answered after the page was put out of sight (a story made, words
    // saved): what that page still had is kept on this device, and sent from here while online.
    const stopHearing = onLeftBehind((who) => {
      if (who === owner) void sendUntried(owner, alive);
    });
    window.addEventListener('beforeunload', ask);
    window.addEventListener('online', online);
    window.addEventListener('pageshow', back);
    return () => {
      stopHearing();
      stopSending();
      window.removeEventListener('beforeunload', ask);
      window.removeEventListener('online', online);
      window.removeEventListener('pageshow', back);
    };
  }, [owner, api]);
  // A page loaded in full, or come to by a link: words never sent go now (REQ-SAV-010).
  useEffect(() => {
    if (!owner || !api) return;
    void sendUntried(owner, {
      get current() {
        return signedIn === owner;
      },
    });
  }, [owner, api, pathname]);
}
