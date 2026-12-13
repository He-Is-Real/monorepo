import type { LegalDocumentName } from './legal-text';
import { type AgreementTexts, agreementTextsHref } from './agreement-texts';
import { loadAnswered, type Unanswered } from './load-answered';

export type LoadedAgreementTexts =
  Extract<AgreementTexts, { ok: true }> | Unanswered;

/**
 * A text to agree to, from the browser (`GET /agreement-texts`), with the rules every read from
 * web's own routes follows (lib/load-answered.ts): never throws; no answer is `noAnswer`, with the
 * call's reference; a restart shows the countdown at the bottom of the screen. Read by the
 * agreement step and by the share flow when a newer sharing consent was saved meanwhile.
 */
export async function loadAgreementTexts(
  document: LegalDocumentName,
  from: number | null,
): Promise<LoadedAgreementTexts> {
  const loaded = await loadAnswered(agreementTextsHref(document, from), (b) => {
    const texts = b as AgreementTexts | null;
    return texts?.ok === true ? texts : undefined;
  });
  return loaded.ok ? loaded.value : loaded;
}
