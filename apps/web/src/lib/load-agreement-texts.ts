import type { LegalDocumentName } from './legal-text';
import { type AgreementTexts, agreementTextsHref } from './agreement-texts';
import { fetchAnswered, isNoAnswer } from './api-user';
import { flushErrorReports, reportNoAnswer } from './error-reports';
import { newReference, traceparent } from './reference';

export type LoadedAgreementTexts =
  | Extract<AgreementTexts, { ok: true }>
  | {
      ok: false;
      /** No answer at all (offline, too slow); otherwise web's server answered with an error. */
      noAnswer: boolean;
      /** The call's reference: its trace id, on web's event for it (REQ-ERR-010). */
      reference: string;
    };

/**
 * A text to agree to, from the browser (`GET /agreement-texts`). The reference is made before
 * the call and sent as its `traceparent`, so web's event for the call carries it. Never throws:
 * a call with no answer is `noAnswer` (the rule every call to our servers follows,
 * `fetchAnswered`: cancelled after the time allowed, so Try again sends a new one) and is
 * reported once the page can reach us again (REQ-ERR-013); any other failure, an error answer or
 * one that can't be read, is a plain failure.
 */
export async function loadAgreementTexts(
  document: LegalDocumentName,
  from: number | null,
): Promise<LoadedAgreementTexts> {
  const reference = newReference();
  let res: Response;
  try {
    res = await fetchAnswered(
      agreementTextsHref(document, from),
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
  if (!res.ok) return failed;
  try {
    const texts = (await res.json()) as AgreementTexts;
    return texts?.ok === true ? texts : failed;
  } catch {
    return failed;
  }
}
