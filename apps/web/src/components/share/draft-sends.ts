import { saveAnswered, saveBegan, saveFailed, stopTrying } from './draft-retry';

/**
 * One save at a time for each of a person's drafts in this tab, whoever started it: the share
 * flow's "Share my …" notice and quiet tries (draft-unsent.ts), or a page's resend when back
 * online (leave-warning.ts; REQ-SAV-007). A save that starts while another of the same draft is
 * under way waits for it, or joins it, and so never races it with an old version (REQ-SAV-001);
 * a story not created yet is one draft too (no id), so it is never created twice (REQ-SAV-003).
 * Each one's end says whether it is tried again by itself (draft-retry.ts).
 */
const sends = new Map<string, Promise<unknown>>();
/** The id each save's draft got while it was under way (`follow`). */
const given = new WeakMap<Promise<unknown>, string>();
/** The share page's own saves (`watch`, draft-unsent.ts): never one it waits for (draft-catch-up.ts). */
export const pageSaves = new WeakSet<Promise<unknown>>();
type Ended = (owner: string, id: string | null, result: unknown) => void;
const listeners = new Set<Ended>();

const keyOf = (owner: string, id: string | null) => `${owner}\n${id ?? ''}`;

/** The save of `owner`'s draft `id` (null: the story not created yet) under way, if any. */
export const underway = (owner: string, id: string | null) =>
  sends.get(keyOf(owner, id));

/** `run` is that draft's one save until it ends; then each listener hears what it answered. */
export function track<T>(
  owner: string,
  id: string | null,
  run: Promise<T>,
): Promise<T> {
  const key = keyOf(owner, id);
  sends.set(key, run);
  saveBegan(owner, id);
  /** The draft's id now, unless a later save of it is already in charge. */
  const mine = (): string | null | undefined => {
    const now = given.get(run) ?? id;
    return sends.get(keyOf(owner, now)) === run ? now : undefined;
  };
  const done = (result?: unknown) => {
    if (sends.get(key) === run) sends.delete(key);
    for (const listener of listeners) listener(owner, id, result);
  };
  run.then(
    (result) => {
      const now = mine();
      if (now !== undefined) {
        saveAnswered(owner, id, now);
        // Refused as changed elsewhere (`Sent`, draft-unsent.ts): never tried again.
        const sent = result as { outcome?: string } | null | undefined;
        if (sent?.outcome === 'changed') stopTrying(owner, now);
      }
      done(result);
    },
    (err: unknown) => {
      const now = mine();
      if (now !== undefined) saveFailed(owner, id, now, err);
      done();
    },
  );
  return run;
}

/**
 * The save of `owner`'s draft `from` under way now is also draft `to`'s, until it ends: a story
 * not created yet keeps its one save under way once its create gives it an id (draft-known.ts).
 */
export function follow(owner: string, from: string | null, to: string) {
  const run = sends.get(keyOf(owner, from));
  if (!run || from === to) return;
  given.set(run, to);
  const key = keyOf(owner, to);
  sends.set(key, run);
  const done = () => {
    if (sends.get(key) === run) sends.delete(key);
  };
  run.then(done, done);
}

/** Hears every tracked save end (a failed one with no answer); answers a way to stop hearing. */
export function onSendEnded(listener: Ended): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type Behind = (owner: string) => void;
const behind = new Set<Behind>();

/**
 * A share page put out of sight (Next keeps a page left in the background) had a save answered:
 * `owner`'s words it still had are now kept on this device, for a page's resend to send.
 */
export function leftBehind(owner: string) {
  for (const listener of behind) listener(owner);
}

/** Hears `leftBehind`; answers a way to stop hearing. */
export function onLeftBehind(listener: Behind): () => void {
  behind.add(listener);
  return () => {
    behind.delete(listener);
  };
}
