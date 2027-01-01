import { ApiUserProblem } from '@/lib/api-user';

/** How often to look again. */
export const LOOK_AGAIN_MS = 3_000;
/** How long to look: after 10 minutes a rating that hasn't come won't (REQ-AIC-006, REQ-AIC-011). */
export const GIVE_UP_MS = 10 * 60_000;
/** This many looks failing one after another is a fault, not a blip. */
const FAULTS = 3;

/** Resolves after `ms`, or at once when `signal` stops the wait. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener('abort', end);
  });

/** Resolves once the page is in view, or `signal` stops the wait. */
const inView = (signal: AbortSignal) =>
  new Promise<void>((done) => {
    const look = () => {
      if (document.visibilityState !== 'visible' && !signal.aborted) return;
      document.removeEventListener('visibilitychange', look);
      signal.removeEventListener('abort', look);
      done();
    };
    document.addEventListener('visibilitychange', look);
    signal.addEventListener('abort', look);
    look();
  });

/**
 * Looks again every few seconds until `look` has an answer. Null when none came in 10 minutes, or
 * `signal` stopped the wait. Nothing is asked while the page is hidden; coming back to it looks at once,
 * however long it was away. One look that fails is tried again; three together throw the last one's error.
 */
export async function waitForAnswer<T>(
  look: () => Promise<T | null>,
  signal: AbortSignal,
): Promise<T | null> {
  const end = Date.now() + GIVE_UP_MS;
  let faults = 0;
  for (;;) {
    await pause(LOOK_AGAIN_MS, signal);
    await inView(signal);
    if (signal.aborted) return null;
    const last = Date.now() >= end;
    try {
      const answer = await look();
      if (signal.aborted) return null;
      if (answer !== null) return answer;
      faults = 0;
    } catch (err) {
      if (++faults >= FAULTS || last) throw err;
    }
    if (last) return null;
  }
}

/** `ask`'s answer, or null while api-admin says it isn't there yet (`404`). */
export async function orNotYet<T>(ask: Promise<T>): Promise<T | null> {
  try {
    return await ask;
  } catch (err) {
    if (err instanceof ApiUserProblem && err.status === 404) return null;
    throw err;
  }
}
