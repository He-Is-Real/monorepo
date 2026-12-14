'use client';

import { useEffect } from 'react';
import { goToTermsAgreement } from '@/components/consent/consent-prompts';
import { PREFIX } from '@/lib/share-storage';
import { dirty, type Stored } from './draft-storage';
import type { LeaveGuard } from './recorder/leave-guard';

/**
 * The browser's own "Leave site? Changes you made may not be saved." (REQ-SAV-008, DH12): while
 * the share flow is open and the person has words our server doesn't have, closing the page,
 * reloading it or following a link out of it asks first. Those words are any draft's not yet
 * saved (just typed, offline, a failed save, a change asked to reload, a draft put away by
 * "Share my …" whose changes haven't been saved) and the words under "Your unsaved changes"
 * (REQ-SAV-006), which are never saved, until Discard or the story is sent. No words of our own:
 * browsers show only theirs.
 *
 * A link to another page of the site would load it within this page (no unload, so no question):
 * while there are such words, it loads it as a new page instead, so the browser asks. Moving
 * between the flow's steps, "Save Draft and Exit" and the page's own Reload stay in the page, so
 * nothing is asked.
 */

/** Set when the page itself loads another page that brings the person back (the terms). */
let onPurpose = false;

/** To the terms of use's own page, which brings the person back to this draft: nothing is asked. */
export function toTermsKeepingWords() {
  onPurpose = true;
  goToTermsAgreement();
}

/** Whether what's kept under `key` holds words the server hasn't got (or never will). */
function unsavedIn(key: string, value: unknown): boolean {
  // "Your unsaved changes" (draft-kept.ts): a list of words, never saved by themselves.
  if (key.includes(':kept:')) return Array.isArray(value) && value.length > 0;
  const s = value as Partial<Stored> | null;
  return (
    !!s &&
    typeof s.local === 'object' &&
    typeof s.saved === 'object' &&
    dirty(s as Stored)
  );
}

/** Whether `owner` has words in this tab the server hasn't got. */
export function unsavedWords(owner: string): boolean {
  try {
    const store = window.sessionStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(`${PREFIX}${owner}:`)) continue;
      if (unsavedIn(key, JSON.parse(store.getItem(key) ?? 'null'))) return true;
    }
  } catch {
    // storage blocked or garbled: nothing known to be unsaved
  }
  return false;
}

/** The link a click would follow out of this page within the site, or null. */
function linkOut(e: MouseEvent): HTMLAnchorElement | null {
  if (e.defaultPrevented || e.button !== 0) return null;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.('a[href]');
  if (!(a instanceof HTMLAnchorElement)) return null;
  if (a.target && a.target !== '_self') return null;
  if (a.hasAttribute('download') || a.origin !== window.location.origin) {
    return null; // another site, or a file: the browser's own handling
  }
  return a.pathname === window.location.pathname ? null : a;
}

/**
 * While mounted, asks before the page goes when `owner` has words not yet saved. `guard` is the
 * recorder's question (recorder/leave-guard.tsx): a link waits for it first.
 */
export function useLeaveWarning(owner: string, guard: LeaveGuard) {
  useEffect(() => {
    onPurpose = false;
    const ask = (e: BeforeUnloadEvent) => {
      if (onPurpose || !unsavedWords(owner)) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const link = (e: MouseEvent) => {
      const a = linkOut(e);
      if (!a || !unsavedWords(owner)) return;
      e.preventDefault();
      e.stopPropagation();
      const href = a.href;
      guard.ask(() => window.location.assign(href));
    };
    // Back from the page loaded on purpose (the browser's back-forward cache): ask again.
    const back = () => {
      onPurpose = false;
    };
    window.addEventListener('beforeunload', ask);
    document.addEventListener('click', link, true);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('beforeunload', ask);
      document.removeEventListener('click', link, true);
      window.removeEventListener('pageshow', back);
    };
  }, [owner, guard]);
}
