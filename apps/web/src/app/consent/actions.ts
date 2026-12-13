'use server';

import {
  agreementRequest,
  type AgreementTexts,
  readAgreementTexts,
} from '@/lib/agreement-texts';

/**
 * A text to agree to (lib/agreement-texts.ts), as a server action: the share flow re-reads the
 * sharing consent through it. The agreement step reads `GET /agreement-texts` instead
 * (app/agreement-texts/route.ts). Anyone can call a server action, so the input is checked again
 * here.
 */
export async function agreementTexts(
  document: unknown,
  from: unknown,
): Promise<AgreementTexts> {
  const request = agreementRequest(document, from);
  return request ? readAgreementTexts(request) : { ok: false };
}
