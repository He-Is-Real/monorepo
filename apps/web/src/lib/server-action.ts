import { NO_ANSWER_AFTER_MS, NoAnswer } from './api-user';
import { flushErrorReports, reportNoAnswer } from './error-reports';
import { newReference } from './reference';

/**
 * A server action called from the browser (web's own server, which reads api-public-read), with
 * the "no answer" rule every browser call follows (REQ-ERR-005, REQ-ERR-013): when the call gets
 * no answer (offline, the connection dropped, nothing back within the time allowed) it throws
 * {@link NoAnswer} carrying a reference made before the call, and the page reports that reference
 * once it can reach us again. Anything else (an answer, a failure on the server) passes through.
 *
 * Next sends the action itself, so the reference can't travel with it as a trace id: a failure
 * on the server has no reference of its own here, and its message makes a fresh one (REQ-ERR-011).
 */
export async function answeredAction<T>(call: () => Promise<T>): Promise<T> {
  const reference = newReference();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new DOMException('no answer in time', 'TimeoutError')),
      NO_ANSWER_AFTER_MS,
    );
  });
  try {
    const answer = await Promise.race([call(), timeout]);
    // Answered: any "no answer" reports waiting can go now.
    void flushErrorReports();
    return answer;
  } catch (err) {
    // `fetch` fails with a TypeError when nothing comes back; a failure on the server doesn't.
    if (!(err instanceof TypeError) && !isTimeout(err)) throw err;
    reportNoAnswer(reference);
    throw new NoAnswer(`no answer: ${(err as Error).name}`, reference);
  } finally {
    clearTimeout(timer);
  }
}

const isTimeout = (err: unknown): boolean =>
  err instanceof DOMException && err.name === 'TimeoutError';
