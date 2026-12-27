import type { Account } from '@/lib/api-user';
import type { MyStory, SubmissionLimits, ThemeCategory } from './share-api';
import type { Step } from './share-steps';

/**
 * The step a draft opens at, from what `draft.load` answered: its upload or writing step, "Thank
 * you" when it was submitted meanwhile, or none when the load was overtaken (`null`).
 */
export const openAt = (editable: boolean | null): Step | null =>
  editable === null ? null : editable ? 'write' : 'done';

/**
 * The step the address's draft opens at once read. A save refused meanwhile until the person
 * agrees keeps the consent step (`asked`: where to go back to after it), then opens the draft.
 */
export const stepOnceRead = (
  editable: boolean | null,
  asked: { current: Step | null },
): Step | null => {
  const next = openAt(editable);
  if (next !== 'write' || !asked.current) return next;
  asked.current = next;
  return 'consent';
};

/** What the share page has read, and whether it can show yet. */
export type Loaded =
  | { state: 'loading' }
  | { state: 'failed' }
  | {
      state: 'ready';
      account: Account;
      limits: SubmissionLimits;
      themes: ThemeCategory[];
      drafts: MyStory[];
      askConsent: boolean;
      /**
       * The address's draft is still being read: "Loading" stays, so the first step never shows
       * before the draft (REQ-SHR-171). What is read again meanwhile (limits, themes, the
       * account) is kept, as it is once the page shows.
       */
      opening: boolean;
    };

/**
 * What a visit with a draft in the address (`id`) starts with: the testimony consent when its latest
 * version isn't agreed, else the draft. Null: no draft, or the terms of use come first.
 */
export const resumeWith = (id: string | null, account: Account) => {
  if (!id || !account.termsOfUse.upToDate) return null;
  return account.testimonyConsent.upToDate ? 'draft' : 'consent';
};

/** The address's draft has been read (or isn't there): the page shows. */
export const opened = (l: Loaded): Loaded =>
  l.state === 'ready' ? { ...l, opening: false } : l;

/** "Loading" shows: nothing is read yet, or the address's draft isn't. */
export const isLoading = (l: Loaded) =>
  l.state === 'loading' || (l.state === 'ready' && l.opening);
