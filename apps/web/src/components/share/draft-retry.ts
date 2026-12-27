import { ApiUserProblem, ApiUserUnavailable } from '@/lib/api-user';
import { MAX_TRIES } from '@/lib/retries';

/**
 * A failed save tried again by itself (REQ-SAV-009), on whichever page the person is on. Every
 * save of a draft goes through draft-sends.ts, which tells this file when one begins and ends, so
 * each draft has one count and one timer, whoever sends it: three tries in all, the first save
 * included (REQ-ERR-033). When the wait is over the draft's sender sends it: the share page that
 * has it open (draft-online.ts), else the header (leave-warning.ts). Kept in memory only: a page
 * loaded in full starts with none, and sends unsaved words at once (REQ-SAV-010).
 */

/** How long after the first failed try the second goes, then after the second the third. */
const WAITS_MS = [30_000, 120_000];

interface Tries {
  count: number;
  timer?: ReturnType<typeof setTimeout>;
}
const sets = new Map<string, Tries>();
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

/** Takes that draft's tries out, its timer stopped; how many there were. */
function take(owner: string, id: string | null): number {
  const key = keyOf(owner, id);
  const set = sets.get(key);
  clearTimeout(set?.timer);
  sets.delete(key);
  return set?.count ?? 0;
}

/** New typing, "Try again" or the browser back online (REQ-SAV-010): that draft's next save is a first try. */
export function startAfresh(owner: string, id: string | null) {
  take(owner, id);
}

/** Nothing more of that draft goes by itself until its tries start afresh. */
export function stopTrying(owner: string, id: string | null) {
  take(owner, id);
  sets.set(keyOf(owner, id), { count: MAX_TRIES });
}

/** A save of that draft begins: one more try, and none waits beside it. */
export function saveBegan(owner: string, id: string | null) {
  const count = take(owner, id) + 1;
  sets.set(keyOf(owner, id), { count });
}

/** A save of draft `from` answered; `id` is its id by now (a create gives it one). */
export function saveAnswered(
  owner: string,
  from: string | null,
  id: string | null,
) {
  take(owner, from);
  take(owner, id);
}

/** A save failed with `err`: another try waits, if tries are left and it may pass by itself. */
export function saveFailed(
  owner: string,
  from: string | null,
  id: string | null,
  err: unknown,
) {
  // Started afresh while it was on its way (more typed): it is the new set's first.
  const count = Math.max(take(owner, from), 1);
  if (from !== id) take(owner, id);
  if (!passesByItself(err)) return stopTrying(owner, id);
  const set: Tries = { count };
  sets.set(keyOf(owner, id), set);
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
