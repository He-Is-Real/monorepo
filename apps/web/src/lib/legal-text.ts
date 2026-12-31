// Browser-safe parts of the legal texts (plan 4e). lib/legal.ts (server reads from
// api-public-read) re-exports them; their Markdown renders through lib/markdown.ts.

/**
 * Plan 4e's four legal texts and the sharing principles (`LegalDocumentName`), each a series of versions numbered from 0, the
 * latest in force: the terms of use and the testimony consent (people agree to them on their
 * account), the social media sharing consent (the optional box at the end of an upload, per
 * story), the privacy notice (shown, never agreed to) and the sharing principles (edited by Admins,
 * shown on no public page).
 */
export type LegalDocumentName =
  | 'terms-of-use'
  | 'testimony-consent'
  | 'social-media-sharing-consent'
  | 'privacy-notice'
  | 'sharing-principles';

export const LEGAL_DOCUMENTS: LegalDocumentName[] = [
  'terms-of-use',
  'testimony-consent',
  'social-media-sharing-consent',
  'privacy-notice',
  'sharing-principles',
];

/** What a person agrees to on their account (`AgreementName`). */
export type AgreementName = 'terms-of-use' | 'testimony-consent';

/** Each text's own public page. */
const PATHS: Record<LegalDocumentName, string> = {
  'terms-of-use': '/terms',
  'testimony-consent': '/testimony-consent',
  'social-media-sharing-consent': '/social-media-sharing-consent',
  'privacy-notice': '/privacy',
};

/** Where web shows a text's latest version: `/terms`, `/testimony-consent`… */
export const documentHref = (document: LegalDocumentName): string =>
  PATHS[document];

/** Where web shows one version of a text, by its number (from 0). */
export const documentVersionHref = (
  document: LegalDocumentName,
  version: number,
): string => `${PATHS[document]}/versions/${version}`;

/** Each text's name as a title. */
export const DOCUMENT_TITLES: Record<LegalDocumentName, string> = {
  'terms-of-use': 'Terms of use',
  'testimony-consent': 'Testimony consent',
  'social-media-sharing-consent': 'Social media sharing',
  'privacy-notice': 'Privacy notice',
  'sharing-principles': 'Sharing principles',
};

/** Each text's name in a sentence ("version 4 of the testimony consent"). */
export const DOCUMENT_NAMES: Record<LegalDocumentName, string> = {
  'terms-of-use': 'terms of use',
  'testimony-consent': 'testimony consent',
  'social-media-sharing-consent': 'social media sharing consent',
  'privacy-notice': 'privacy notice',
  'sharing-principles': 'sharing principles',
};

/** "3 Oct 2026", the same on the server and in the browser (UK time). */
export const shortDate = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Europe/London',
  }).format(new Date(iso));

/** "29 October 2026", the same on the server and in the browser (UK time). */
export const longDate = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/London',
  }).format(new Date(iso));
