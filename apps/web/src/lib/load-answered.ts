import { reportRestarting } from '@/components/restarting/restarting-message';
import { fetchAnswered, isNoAnswer } from './api-user';
import { flushErrorReports, reportNoAnswer } from './error-reports';
import { newReference, traceparent } from './reference';
import { restartingSecondsOf } from './restarting';

/** A read from web's own routes that failed. */
export interface Unanswered {
  ok: false;
  /** No answer at all (offline, too slow); otherwise web's server answered with an error. */
  noAnswer: boolean;
  /** The call's reference: its trace id, on web's event for it (REQ-ERR-010). */
  reference: string;
  /** Set when web's server said the database is restarting: the seconds until worth trying again. */
  restartingSeconds?: number;
}

export type Answered<T> = { ok: true; value: T } | Unanswered;

/**
 * A GET from the browser to one of web's own routes (`/agreement-texts`, `/heart-cards`,
 * `/card-player`), which read api-public-read for it. Plain GETs rather than server actions: Next
 * runs server actions one at a time, so one with no answer would hold every later one (Try again
 * included) behind it, while this request is cancelled when the browser gives up.
 *
 * The reference is made before the call and sent as its `traceparent`, so web's event for the call
 * carries it. Never throws: a call with no answer is `noAnswer` (`fetchAnswered`: cancelled after
 * the time allowed) and is reported once the page can reach us again (REQ-ERR-013). A `503
 * service_restarting` is `restartingSeconds` and shows the countdown at the bottom of the screen
 * (REQ-ERR-025), as api-user's restarts do, unless `quiet` (a read that shows no message of its
 * own). A read that works never takes the countdown away: these routes read api-public-read, which
 * can answer from what it keeps while the database is down, so only a call to api-user or
 * api-staff that works does (REQ-ERR-027). `status` lets a caller name an answer of its own (404:
 * gone); any other error answer, or one `read` can't use, is a plain failure.
 */
export async function loadAnswered<T>(
  href: string,
  read: (body: unknown) => T | undefined,
  options: {
    status?: (status: number) => T | undefined;
    /** Shows nothing for a restart: the caller says nothing about this read when it fails. */
    quiet?: boolean;
  } = {},
): Promise<Answered<T>> {
  const reference = newReference();
  let res: Response;
  try {
    res = await fetchAnswered(
      href,
      { cache: 'no-store', headers: { traceparent: traceparent(reference) } },
      reference,
    );
  } catch (err) {
    reportNoAnswer(reference);
    return { ok: false, noAnswer: isNoAnswer(err), reference };
  }
  // Answered: any "no answer" reports waiting can go now.
  void flushErrorReports();
  const failed = { ok: false, noAnswer: false, reference } as const;
  if (!res.ok) {
    const own = options.status?.(res.status);
    if (own !== undefined) return { ok: true, value: own };
    const restartingSeconds = await restartingSecondsOf(res);
    if (restartingSeconds === undefined) return failed;
    if (!options.quiet) reportRestarting(restartingSeconds, reference);
    return { ...failed, restartingSeconds };
  }
  let value: T | undefined;
  try {
    value = read(await res.json());
  } catch {
    return failed;
  }
  if (value === undefined) return failed;
  return { ok: true, value };
}
