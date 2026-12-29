import {
  type Account,
  ApiUserProblem,
  ApiUserUnavailable,
  isInputRefusal,
} from '@/lib/api-user';
import type { AgreementName } from '@/lib/legal-text';
import { MAX_TRIES } from '@/lib/retries';
import type { ShareHold } from '@/lib/share-storage';
import {
  readRefusal,
  removeRefusal,
  waitingFor,
  writeRefusal,
} from './draft-storage';

/**
 * A failed save tried again by itself (REQ-SAV-009), on whichever page the person is on. Every
 * save of a draft goes through draft-sends.ts, which tells this file when one begins and ends, so
 * each draft has one count and one timer, whoever sends it: three tries in all, the first save
 * included (REQ-ERR-033). When the wait is over the draft's sender sends it: the share page that
 * has it open (draft-online.ts), else the header (leave-warning.ts). Kept in memory only: a page
 * loaded in full starts with none, and sends unsaved words at once (REQ-SAV-010).
 *
 * A refusal of what the person wrote or has yet to agree to is never sent again by itself
 * (REQ-ERR-038): it is kept in this tab (draft-storage.ts), so neither a page load nor being back
 * online sends it, until the person types, presses something that saves, or agrees.
 */

/** How long after the first failed try the second goes, then after the second the third. */
const WAITS_MS = [30_000, 120_000];

interface Tries {
  count: number;
  timer?: ReturnType<typeof setTimeout>;
  /** The last failed try's error. */
  error?: unknown;
}
const sets = new Map<string, Tries>();
/**
 * The drafts whose last try failed, until a save of them answers (not-saved-notice.tsx), each
 * with its latest failed try's error, kept while new tries go.
 */
const left = new Map<string, unknown>();
type Due = (owner: string, id: string | null) => void;
const senders = new Set<Due>();

const keyOf = (owner: string, id: string | null) => `${owner}\n${id ?? ''}`;

/**
 * Whether a failed save may pass by itself (no answer, a server error, the database restarting),
 * so it is tried again; a refusal is not (REQ-ERR-038).
 */
export const passesByItself = (err: unknown): boolean =>
  err instanceof ApiUserUnavailable ||
  (err instanceof ApiUserProblem && err.status >= 500);

/** The agreement a refused write waits for, if that is why (plan 4e). */
export const agreementFor = (err: unknown): AgreementName | null => {
  const code = err instanceof ApiUserProblem ? err.code : undefined;
  if (code === 'testimony_consent_required') return 'testimony-consent';
  return code === 'terms_agreement_required' ? 'terms-of-use' : null;
};

/** Takes that draft's tries out, its timer stopped. */
function take(owner: string, id: string | null): Tries {
  const key = keyOf(owner, id);
  const set = sets.get(key);
  clearTimeout(set?.timer);
  sets.delete(key);
  return { count: set?.count ?? 0, error: set?.error };
}

/**
 * Our server refused draft `id`'s save with `err`. A fault on our side is not such a refusal, even
 * as a 4xx (a wrong "not found"): it may be gone the next time.
 */
export function noteRefused(hold: ShareHold, id: string | null, err: unknown) {
  if (isInputRefusal(err)) writeRefusal(hold, id, agreementFor(err) ?? 'other');
}

/**
 * Draft `id` changed elsewhere (REQ-SAV-001): only Reload, or a read that finds the same words and
 * picture, lifts it; never typing or a press alone, which would send this page's older words.
 */
export const noteChanged = (hold: ShareHold, id: string | null) =>
  writeRefusal(hold, id, 'changed');

/** That draft's last save was refused, and the person hasn't acted since. */
export const isRefused = (owner: string, id: string | null): boolean =>
  readRefusal(owner, id) !== null;

/**
 * The person typed, or pressed something that carries that draft on: it may be sent again, unless
 * it changed elsewhere (`noteChanged`).
 */
export function personActed(owner: string, id: string | null) {
  startAfresh(owner, id);
  if (readRefusal(owner, id) !== 'changed') removeRefusal(owner, id);
}

/**
 * The person is on the latest version of `agreement`: what waited for it may be sent again. A
 * story not created yet isn't sent by that alone: they go back to its words to carry it on.
 */
export function agreedTo(owner: string, agreement: AgreementName) {
  for (const id of waitingFor(owner, agreement)) {
    removeRefusal(owner, id);
    if (id !== null) startAfresh(owner, id);
  }
}

/** `owner`'s account as just read: what they agreed to, here or in another tab, counts. */
export function noteAgreed(owner: string, account: Account) {
  if (account.termsOfUse.upToDate) agreedTo(owner, 'terms-of-use');
  if (account.testimonyConsent.upToDate) agreedTo(owner, 'testimony-consent');
}

/** New typing, "Try again" or the browser back online (REQ-SAV-010): that draft's next save is a first try. */
export function startAfresh(owner: string, id: string | null) {
  take(owner, id);
}

/** Nothing more of that draft goes by itself until its tries start afresh. */
export function stopTrying(
  owner: string,
  id: string | null,
  error: unknown = take(owner, id).error,
) {
  take(owner, id);
  sets.set(keyOf(owner, id), { count: MAX_TRIES, error });
  if (error === undefined || isRefused(owner, id))
    left.delete(keyOf(owner, id));
  else left.set(keyOf(owner, id), error);
}

/** That draft's last try failed, and no save of it has answered since: its latest error, else none. */
export const leftError = (owner: string, id: string | null): unknown =>
  left.get(keyOf(owner, id));

/** How many of that draft's three tries are left, whoever sent the ones made. */
export const triesLeft = (owner: string, id: string | null): number =>
  isRefused(owner, id)
    ? 0
    : Math.max(0, MAX_TRIES - (sets.get(keyOf(owner, id))?.count ?? 0));

/** The error of that draft's last failed try since its words were typed, if any. */
export const lastFailure = (owner: string, id: string | null): unknown =>
  sets.get(keyOf(owner, id))?.error;

/**
 * A save of that draft begins: one more try, and none waits beside it. One refused before only
 * begins because the person acted.
 */
export function saveBegan(owner: string, id: string | null) {
  const { count, error } = take(owner, id);
  removeRefusal(owner, id);
  sets.set(keyOf(owner, id), { count: count + 1, error });
}

/** A save of draft `from` answered; `id` is its id by now (a create gives it one). */
export function saveAnswered(
  owner: string,
  from: string | null,
  id: string | null,
) {
  take(owner, from);
  take(owner, id);
  left.delete(keyOf(owner, from));
  left.delete(keyOf(owner, id));
  // It answered by asking to reload.
  if (isRefused(owner, id)) stopTrying(owner, id);
}

/** A save failed with `err`: another try waits, if tries are left and it may pass by itself. */
export function saveFailed(
  owner: string,
  from: string | null,
  id: string | null,
  err: unknown,
) {
  // Started afresh while it was on its way (more typed): it is the new set's first.
  const count = Math.max(take(owner, from).count, 1);
  if (from !== id) {
    take(owner, id);
    if (left.delete(keyOf(owner, from))) left.set(keyOf(owner, id), err);
  }
  if (!passesByItself(err)) return stopTrying(owner, id, err);
  const set: Tries = { count, error: err };
  sets.set(keyOf(owner, id), set);
  if (count >= MAX_TRIES || left.has(keyOf(owner, id)))
    left.set(keyOf(owner, id), err);
  // Offline, being back online sends it (REQ-SAV-007).
  if (count >= MAX_TRIES || !navigator.onLine) return;
  set.timer = setTimeout(
    () => {
      set.timer = undefined;
      if (navigator.onLine) sendNow(owner, id);
    },
    WAITS_MS[count - 1],
  );
}

/** Asks that draft's sender to send it. */
export function sendNow(owner: string, id: string | null) {
  for (const sender of [...senders]) sender(owner, id);
}

/** Hears `sendNow`; answers a way to stop hearing. */
export function onSendNow(sender: Due): () => void {
  senders.add(sender);
  return () => {
    senders.delete(sender);
  };
}

/** Another try of that draft waits for its time. */
export const willTryAgain = (owner: string, id: string | null): boolean =>
  sets.get(keyOf(owner, id))?.timer !== undefined;

/** That draft's words were tried since they were typed, or since the page loaded. */
export const tried = (owner: string, id: string | null): boolean =>
  sets.has(keyOf(owner, id));
