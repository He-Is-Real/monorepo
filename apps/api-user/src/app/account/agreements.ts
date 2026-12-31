import {
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';

/**
 * Plan 4e: what a person agrees to on their account (`AgreementName`), each a pointer on their
 * `user` row to a version of one text, with the database's time of agreeing.
 */
export const AGREEMENTS = {
  'terms-of-use': { pointer: 'termsOfUse', table: 'termsOfUseAgreement' },
  'testimony-consent': {
    pointer: 'testimonyConsent',
    table: 'testimonyConsent',
  },
  // SP1: beside the testimony consent, before a story. Not a legal text.
  'sharing-principles': {
    pointer: 'sharingPrinciples',
    table: 'sharingPrinciples',
  },
} as const;
export type AgreementName = keyof typeof AGREEMENTS;
export const isAgreementName = (a: string): a is AgreementName =>
  Object.hasOwn(AGREEMENTS, a);

/** The contract's `Agreement`: a version someone agreed to, and when. */
export interface Agreement {
  version: number;
  agreedAt: string;
}

/** The contract's `AgreementState`. */
export interface AgreementState {
  agreed: Agreement | null;
  latestVersion: number;
  upToDate: boolean;
}

export interface Agreements {
  termsOfUse: AgreementState;
  testimonyConsent: AgreementState;
  /**
   * Absent while the database has no sharing principles: this server may be live a few minutes
   * before the database has them (WORK-033), and until then nothing asks for them.
   */
  sharingPrinciples?: AgreementState;
}

/** An `Agreement` from a pointer's version and time, or null for none. */
export function agreementOf(
  version: number | null | undefined,
  at: string | null | undefined,
): Agreement | null {
  return typeof version === 'number' && at
    ? { version, agreedAt: new Date(at).toISOString() }
    : null;
}

/**
 * "Agree first" (plan 4e; Joel, 2026-11-01): the database's refusals of a person's write until
 * they agree to the latest terms of use, testimony consent or sharing principles (SP1), and of an
 * agreement on a version that isn't the latest any more, as the contract's problems. `undefined` for anything else.
 * The schema's other agreement refusals (agreement_not_own, agreement_time, agreement_kept,
 * legal_version_kept) are left unmapped on purpose: they mean our own code wrote wrongly, so they
 * answer 500.
 */
export function agreementRefusalOf(err: unknown): HttpException | undefined {
  if (err instanceof HttpException) return undefined;
  const message = err instanceof Error ? err.message : String(err);
  if (/\bterms_agreement_required:/.test(message)) {
    return new ForbiddenException({
      code: 'terms_agreement_required',
      message: 'Please agree to the latest terms of use first',
    });
  }
  if (/\btestimony_consent_required:/.test(message)) {
    return new ForbiddenException({
      code: 'testimony_consent_required',
      message: 'Please agree to the latest testimony consent first',
    });
  }
  if (/\bsharing_principles_required:/.test(message)) {
    return new ForbiddenException({
      code: 'sharing_principles_required',
      message: 'Please agree to the latest sharing principles first',
    });
  }
  if (/\bagreement_version_changed:/.test(message)) {
    return new ConflictException({
      code: 'agreement_version_changed',
      message:
        'A newer version was saved since this page showed it: read what changed, then agree again',
    });
  }
  return undefined;
}
