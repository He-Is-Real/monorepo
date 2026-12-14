'use client';

import { useEffect } from 'react';
import { goToTermsAgreement } from '@/components/consent/consent-prompts';
import type { ApiUser } from '@/lib/api-user';
import { PREFIX } from '@/lib/share-storage';
import { sendKept } from './draft-unsent';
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
 * When the browser is back online on a page without the share flow, each kept draft is sent by
 * itself with the usual save (`sendKept`: its version, never overwriting); one changed elsewhere
 * stays kept, and the share page asks to reload when it is carried on. With the share flow open,
 * its own resend does it (draft-online.ts), so nothing is sent twice.
 */

/** Set when the page itself loads another page that brings the person back (the terms). */
let onPurpose = false;
/** How many share flows are on the page now (`useShareOpen`). */
let shareOpen = 0;

/** To the terms of use's own page, which brings the person back to this draft: nothing is asked. */
export function toTermsKeepingWords() {
  onPurpose = true;
  goToTermsAgreement();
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
  const store = window.sessionStorage;
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(`${PREFIX}${owner}:`))
      yield [key, JSON.parse(store.getItem(key) ?? 'null')];
  }
}

/** Whether `owner` has words in this tab the server hasn't got. */
export function unsavedWords(owner: string): boolean {
  try {
    for (const [key, value] of keptOf(owner))
      if (unsavedIn(key, value)) return true;
  } catch {
    // storage blocked or garbled: nothing known to be unsaved
  }
  return false;
}

/** The ids of `owner`'s drafts kept in this tab with changes the server hasn't got. */
function draftsToSend(owner: string): string[] {
  const ids: string[] = [];
  try {
    for (const [, value] of keptOf(owner))
      if (isDirtyDraft(value) && value.draftId) ids.push(value.draftId);
  } catch {
    // storage blocked or garbled: nothing to send
  }
  return ids;
}

/** The share flow is on the page: its own resend handles being back online. */
export function useShareOpen() {
  useEffect(() => {
    shareOpen++;
    return () => {
      shareOpen--;
    };
  }, []);
}

/**
 * On every page, for the person signed in (`owner`, as the share flow names them, with `api`):
 * the browser's question while words aren't saved, and sending kept drafts when back online.
 */
export function useKeptWords(owner: string | null, api: ApiUser | null) {
  useEffect(() => {
    if (!owner) return;
    onPurpose = false;
    const alive = { current: true };
    const ask = (e: BeforeUnloadEvent) => {
      if (onPurpose || !unsavedWords(owner)) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const online = () => {
      if (!api || shareOpen > 0) return;
      const calls = shareApi(api);
      void (async () => {
        // One at a time, each the usual save; a failure leaves that draft kept.
        for (const id of draftsToSend(owner)) {
          if (!alive.current) return;
          await sendKept(calls, owner, id, alive).catch(() => undefined);
        }
      })();
    };
    // Back from the page loaded on purpose (the browser's back-forward cache): ask again.
    const back = () => {
      onPurpose = false;
    };
    window.addEventListener('beforeunload', ask);
    window.addEventListener('online', online);
    window.addEventListener('pageshow', back);
    return () => {
      alive.current = false;
      window.removeEventListener('beforeunload', ask);
      window.removeEventListener('online', online);
      window.removeEventListener('pageshow', back);
    };
  }, [owner, api]);
}
