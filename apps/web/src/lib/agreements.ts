import { type Account, type Agreement, ApiUserProblem } from './api-user';
import {
  AGREEMENT_KEY,
  type AgreementName,
  STORY_AGREEMENTS,
} from './legal-text';

/** A text the person is asked to agree to, and the version they agreed to before (null: none). */
export interface Asked {
  document: AgreementName;
  agreed: Agreement | null;
}

/** What `account` still has to agree to before a story, in the order asked (none: nothing). */
export const storyAgreementsNeeded = (account: Account): Asked[] =>
  STORY_AGREEMENTS.flatMap((document) => {
    const state = account[AGREEMENT_KEY[document]];
    return state && !state.upToDate ? [{ document, agreed: state.agreed }] : [];
  });

/**
 * What the share flow's consent step asks for: what is still needed; or every text again when a
 * save was refused for one and the account, read since, needs none (agreed in another tab).
 */
export function storyAgreementsAsked(account: Account): Asked[] {
  const needed = storyAgreementsNeeded(account);
  if (needed.length > 0) return needed;
  return STORY_AGREEMENTS.flatMap((document) => {
    const state = account[AGREEMENT_KEY[document]];
    return state ? [{ document, agreed: state.agreed }] : [];
  });
}

/** Whether nothing has to be agreed to before a story. */
export const storyAgreed = (account: Account): boolean =>
  storyAgreementsNeeded(account).length === 0;

/** The database's "agree first" refusals (403): each one's code, and the text it asks for. */
const REFUSED_FOR: Record<string, AgreementName> = {
  terms_agreement_required: 'terms-of-use',
  testimony_consent_required: 'testimony-consent',
  sharing_principles_required: 'sharing-principles',
};

/** The text api-user asks the person to agree to before it does what was asked, if that's why. */
export const agreementFor = (err: unknown): AgreementName | null =>
  (err instanceof ApiUserProblem && REFUSED_FOR[err.code ?? '']) || null;
