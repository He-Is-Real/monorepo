// Browser-safe parts of the legal texts (plan 4e). lib/legal.ts (server reads from
// api-public-read) re-exports them; their Markdown renders through lib/markdown.ts.

/** The texts with their own public page, one page per version: plan 4e's four legal texts. */
export const PUBLIC_DOCUMENTS = [
  'terms-of-use',
  'testimony-consent',
  'social-media-sharing-consent',
  'privacy-notice',
] as const;
export type PublicDocument = (typeof PUBLIC_DOCUMENTS)[number];

/**
 * Every versioned text (`LegalDocumentName`), each a series of versions numbered from 0, the
 * latest in force: the terms of use and the testimony consent (people agree to them on their
 * account), the social media sharing consent (the optional box at the end of an upload, per
 * story), the privacy notice (shown, never agreed to), and three that aren't legal texts: the
 * sharing principles (agreed beside the testimony consent; no page of their own), and the
 * preparation guidelines and the questions to guide you (/get-ready shows the latest).
 */
export type LegalDocumentName =
  | PublicDocument
  | 'sharing-principles'
  | 'preparation-guidelines'
  | 'guiding-questions';

/** The texts Admins edit at /admin/consent, in the order of their tabs. */
export const CONSENT_DOCUMENTS: LegalDocumentName[] = [
  ...PUBLIC_DOCUMENTS,
  'sharing-principles',
];

/** The texts Admins edit at /admin/get-ready. */
export const GET_READY_DOCUMENTS: LegalDocumentName[] = [
  'preparation-guidelines',
  'guiding-questions',
];

/** What a person agrees to before a story, beside each other (SP1), in the order asked. */
export const STORY_AGREEMENTS = [
  'testimony-consent',
  'sharing-principles',
] as const;

/** What a person agrees to on their account (`AgreementName`). */
export type AgreementName = 'terms-of-use' | (typeof STORY_AGREEMENTS)[number];

/** The account's field for each text a person agrees to. */
export const AGREEMENT_KEY = {
  'terms-of-use': 'termsOfUse',
  'testimony-consent': 'testimonyConsent',
  'sharing-principles': 'sharingPrinciples',
} as const satisfies Record<AgreementName, string>;
export type AgreementKey = (typeof AGREEMENT_KEY)[AgreementName];

/** Each legal text's own public page. */
const PATHS: Record<PublicDocument, string> = {
  'terms-of-use': '/terms',
  'testimony-consent': '/testimony-consent',
  'social-media-sharing-consent': '/social-media-sharing-consent',
  'privacy-notice': '/privacy',
};

export const isPublicDocument = (d: LegalDocumentName): d is PublicDocument =>
  d in PATHS;

/** Where web shows a text's latest version: `/terms`, `/testimony-consent`… */
export const documentHref = (document: PublicDocument): string =>
  PATHS[document];

/** Where web shows one version of a text, by its number (from 0). */
export const documentVersionHref = (
  document: PublicDocument,
  version: number,
): string => `${PATHS[document]}/versions/${version}`;

/** Each text's name as a title. */
export const DOCUMENT_TITLES: Record<LegalDocumentName, string> = {
  'terms-of-use': 'Terms of use',
  'testimony-consent': 'Testimony consent',
  'social-media-sharing-consent': 'Social media sharing',
  'privacy-notice': 'Privacy notice',
  'sharing-principles': 'Sharing principles',
  'preparation-guidelines': 'Preparation guidelines',
  'guiding-questions': 'Questions to guide you',
};

/** Each text's name in a sentence ("version 4 of the testimony consent"). */
export const DOCUMENT_NAMES: Record<LegalDocumentName, string> = {
  'terms-of-use': 'terms of use',
  'testimony-consent': 'testimony consent',
  'social-media-sharing-consent': 'social media sharing consent',
  'privacy-notice': 'privacy notice',
  'sharing-principles': 'sharing principles',
  'preparation-guidelines': 'preparation guidelines',
  'guiding-questions': 'questions to guide you',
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
