'use client';

import { useEffect } from 'react';
import { goToTermsAgreement } from '@/components/consent/consent-prompts';
import { PREFIX } from '@/lib/share-storage';
import { dirty, type Stored } from './draft-storage';

/**
 * The browser's own "Leave site? Changes you made may not be saved." (REQ-SAV-008, DH12): while
 * the share flow is open and any of the person's drafts has words our server doesn't have yet
 * (typed and not saved yet, offline, a failed save, a change asked to reload, or the draft put
 * away by "Share my …" whose changes haven't been saved), closing the page, reloading it or
 * following a link out of it asks first. No words of our own: browsers show only theirs.
 *
 * Moving between the flow's steps, "Save Draft and Exit" and the page's own Reload stay in the
 * page, so nothing is asked. "Your unsaved changes" (REQ-SAV-006) are never saved by themselves,
 * so they don't count.
 */

/** Set when the page itself loads another page that brings the person back (the terms). */
let onPurpose = false;

/** To the terms of use's own page, which brings the person back to this draft: nothing is asked. */
export function toTermsKeepingWords() {
  onPurpose = true;
  goToTermsAgreement();
}

/** Whether `owner` has a draft in this tab with words the server hasn't got. */
export function unsavedWords(owner: string): boolean {
  try {
    const store = window.sessionStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(`${PREFIX}${owner}:`)) continue;
      const s = JSON.parse(store.getItem(key) ?? 'null') as Partial<Stored>;
      if (s && typeof s.local === 'object' && typeof s.saved === 'object') {
        if (dirty(s as Stored)) return true;
      }
    }
  } catch {
    // storage blocked or garbled: nothing known to be unsaved
  }
  return false;
}

/** While mounted, asks before the page goes when `owner` has words not yet saved. */
export function useLeaveWarning(owner: string) {
  useEffect(() => {
    onPurpose = false;
    const ask = (e: BeforeUnloadEvent) => {
      if (onPurpose || !unsavedWords(owner)) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // Back from the page loaded on purpose (the browser's back-forward cache): ask again.
    const back = () => {
      onPurpose = false;
    };
    window.addEventListener('beforeunload', ask);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('beforeunload', ask);
      window.removeEventListener('pageshow', back);
    };
  }, [owner]);
}
