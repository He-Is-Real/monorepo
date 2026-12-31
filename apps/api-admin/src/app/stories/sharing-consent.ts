/**
 * The social media sharing consent ticked for a story, as the API gives it (`Agreement`), or
 * `null` when the box wasn't ticked.
 */
export const sharingConsentOf = (s: {
  sharingVersion?: number | null;
  sharingAt?: string | null;
}) =>
  s.sharingVersion != null && s.sharingAt
    ? {
        version: s.sharingVersion,
        agreedAt: new Date(s.sharingAt).toISOString(),
      }
    : null;
