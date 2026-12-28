import type { ReactNode } from 'react';
import { ErrorReference } from '@/components/errors/error-reference';
import { ourSideProblem } from '@/components/errors/problem';
import {
  ApiUserProblem,
  ApiUserUnavailable,
  isInputRefusal,
  isNoAnswer,
  NotSignedIn,
} from '@/lib/api-user';
import { referenceOf } from '@/lib/reference';

/**
 * What a staff page (`/moderation`, `/admin` and below) says when something failed: every error
 * there goes through here (REQ-ERR-051). What failed, why, and the code with its status, then the
 * reference. `what` is this page's own words for the action ("The story couldn’t be approved."),
 * and comes first unless api-admin's `detail` names it more closely ({@link NAMES_THE_ACTION}).
 * `what` never holds personal data: no email or IP address (REQ-ERR-032).
 *
 * Three keep their plain words: being signed out, a refusal of what they sent
 * (`isInputRefusal`), and a call that got no answer. Never for a public page, even when staff are
 * looking at it. The cause is text, never markup: React escapes it.
 */
export function staffProblem(err: unknown, what: string): ReactNode {
  if (err instanceof NotSignedIn) return 'You’re signed out. Sign in again.';
  const own = isInputRefusal(err) && refusalText(err);
  if (own) return own;
  if (isNoAnswer(err)) return ourSideProblem(err);
  return (
    <>
      <span className="[overflow-wrap:anywhere]">{inFull(err, what)}</span>
      <ErrorReference
        as="span"
        reference={referenceOf(err)}
        className="mt-1 block"
      />
    </>
  );
}

/** An answer that said it worked and held nothing: the page has nothing to show for that call. */
export const emptyAnswer = (reference: string) =>
  new ApiUserUnavailable('The answer was empty', reference);

/** An input refusal's own words, about what they sent. */
const refusalText = (err: unknown): string | undefined =>
  err instanceof ApiUserProblem
    ? (err.problem.errors?.[0]?.message ?? err.problem.detail)
    : undefined;

/**
 * The codes whose `detail` says what failed ("The picture couldn’t be checked."). Any other's says
 * why ("Our compute is currently restarting."), so it follows the action.
 */
const NAMES_THE_ACTION: ReadonlySet<string> = new Set([
  'bunny_unavailable',
  'clerk_unavailable',
]);

/** What failed, the cause, then the code and status; an error of the page's own has no code. */
function inFull(err: unknown, what: string): string {
  const problem = err instanceof ApiUserProblem ? err.problem : undefined;
  const cause = problem ? problem.cause : ownCause(err);
  const { code = '', detail } = problem ?? {};
  const words = [
    ...(detail && NAMES_THE_ACTION.has(code) ? [detail] : [what, detail]).map(
      (text) => text && sentence(text),
    ),
    cause && sentence(cause),
    problem && `${problem.code ?? problem.title} (${problem.status})`,
  ];
  return words.filter(Boolean).join(' ');
}

/**
 * Why, when no API said: our own words for an answer that couldn't be read. Any other error's kind
 * only ("TypeError"): its words (Clerk's, when it can't give a token) were never cleaned of
 * secrets as api-admin's are (REQ-ERR-052).
 */
const ownCause = (err: unknown): string | undefined =>
  err instanceof ApiUserUnavailable
    ? err.message
    : err instanceof Error
      ? err.name
      : undefined;

/** `text` with a full stop, unless it already ends a sentence (inside a quote or bracket too). */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]["'”’)\]]*$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
