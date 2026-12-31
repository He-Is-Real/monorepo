import type { TranscriptParagraph } from '@heisreal/contracts/transcript';
import { isPublished, OWNER_FILE_FIELDS, runQuery } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';
import { OWNER_STATUS_FIELDS } from '../stories/stories.store';
import { withoutAdmins } from '../stories/upload-limits.store';

/**
 * Everything the database holds about the person, read in one query in **their own session**
 * (the database runs as them): every table below shows a person their own rows and nobody else's, so the export can't
 * reach anyone else's data whatever this query asks. A status entry's moderator (`by`) reads as
 * absent to them (api-admin's alone). Their own "sent" entries carry the IP address the story was sent
 * from while it is still kept (30 days, Joel 2026-11-14): the field reads to its owner and
 * api-admin only. Status, feedback and dates are GetStory's
 * (OWNER_STATUS_FIELDS), and the file has the whole log ("Download my data includes the log").
 */
const HELD_SQL = `
LET $stories = SELECT id, slug, title, body, bylineName, primaryFormat,
    themeRefs.map(|$t| { id: record::id($t), name: $t.name }) AS themes, ${OWNER_FILE_FIELDS},
    ${OWNER_STATUS_FIELDS},
    createdAt, updatedAt, fn::story::deletes_at(id) AS deletesAt,
    IF socialMediaSharingConsent != NONE { record::id(socialMediaSharingConsent) } AS sharingVersion,
    socialMediaSharingConsentAgreedAt AS sharingAt
  FROM story WHERE submitter = $auth ORDER BY createdAt DESC, id DESC;
LET $mine = $stories.map(|$s| $s.id);
LET $hearts = SELECT id, story AS ref, record::id(story) AS story,
    time::from_ulid(record::id(id)) AS createdAt
  FROM favourite WHERE person = $auth ORDER BY id DESC;
LET $hearted = $hearts.map(|$h| $h.ref);
RETURN {
  user: (SELECT record::id(id) AS id, createdAt,
      IF termsOfUse != NONE { record::id(termsOfUse) } AS termsVersion,
      termsOfUseAgreedAt AS termsAt,
      IF testimonyConsent != NONE { record::id(testimonyConsent) } AS testimonyVersion,
      testimonyConsentAgreedAt AS testimonyAt,
      IF sharingPrinciples != NONE { record::id(sharingPrinciples) } AS principlesVersion,
      sharingPrinciplesAgreedAt AS principlesAt
    FROM ONLY $auth),
  stories: $stories,
  published: IF array::len($mine) > 0 {
    (SELECT record::id(id) AS id, currentStatus.publishedAt AS publishedAt FROM $mine
       WHERE ${isPublished()})
  } ELSE { [] },
  -- Every entry of their stories' status logs (R6), oldest first: theirs, the moderators' (never
  -- who) and the system's.
  history: IF array::len($mine) > 0 {
    (SELECT record::id(story) AS story, action, status, actor, comment, storyVersion, at, publishedAt,
        hiddenReason, IF at > fn::story::sender_ips_expire_before() { senderIp } AS senderIp, senderEmail, id
       FROM storyStatusLog WHERE story IN $mine ORDER BY at ASC, id ASC)
  } ELSE { [] },
  hearts: $hearts.map(|$h| { story: $h.story, createdAt: $h.createdAt }),
  heartedPublic: IF array::len($hearted) > 0 {
    (SELECT record::id(id) AS id, slug FROM $hearted WHERE ${isPublished()})
  } ELSE { [] },
  limits: (SELECT trusted, openDraftsMax, submissionsPer7Days, uploadRequestsPerHour,
      uploadsPer7Days, updatedAt
    FROM ONLY type::record('submitterLimits', record::id($auth))),
  effective: fn::limits::effective($auth),
  submissions: (SELECT at FROM submissionLog WHERE person = $auth ORDER BY at ASC),
  recentUploads: (SELECT at, format FROM uploadLog WHERE person = $auth ORDER BY at ASC),
  uploads: (SELECT record::id(id) AS id, record::id(story) AS story, format, contentType,
      sizeBytes, durationSeconds, at, renewedAt, transcript
    FROM storyFile WHERE person = $auth ORDER BY at ASC, id ASC),
  keys: (SELECT record::id(id)[2] AS key, status, expiresAt FROM idempotencyKey
    WHERE record::id(id)[0] = 'api-user' AND record::id(id)[1] = $auth ORDER BY expiresAt ASC)
};`;

export type Opt<T> = T | null | undefined;

/** What HELD_SQL answers. */
export interface Held {
  user: {
    id: string;
    createdAt: string;
    termsVersion?: Opt<number>;
    termsAt?: Opt<string>;
    testimonyVersion?: Opt<number>;
    testimonyAt?: Opt<string>;
    principlesVersion?: Opt<number>;
    principlesAt?: Opt<string>;
  } | null;
  stories: {
    id: string;
    slug: string;
    status: string;
    title: string;
    body?: Opt<string>;
    bylineName?: Opt<string>;
    primaryFormat: string;
    themes: { id: string; name?: Opt<string> }[];
    media?: Opt<
      {
        format: 'video' | 'audio';
        bunnyVideoId?: Opt<string>;
        thumbnailPath?: Opt<string>;
        width?: Opt<number>;
        height?: Opt<number>;
        durationSeconds?: Opt<number>;
        processing?: Opt<string>;
      }[]
    >;
    image?: Opt<{
      path: string;
      width: number;
      height: number;
    }>;
    rejectionFeedback?: Opt<string>;
    createdAt: string;
    updatedAt: string;
    submittedAt?: Opt<string>;
    approvedAt?: Opt<string>;
    deletesAt?: Opt<string>;
    sharingVersion?: Opt<number>;
    sharingAt?: Opt<string>;
  }[];
  published: { id: string; publishedAt: string }[];
  history: {
    story: string;
    action: string;
    status: string;
    actor: 'person' | 'moderator' | 'system';
    comment?: Opt<string>;
    storyVersion: number;
    at: string;
    publishedAt?: Opt<string>;
    hiddenReason?: Opt<string>;
    senderIp?: Opt<string>;
    senderEmail?: Opt<string>;
  }[];
  hearts: { story: string; createdAt: string }[];
  heartedPublic: { id: string; slug: string }[];
  limits: Opt<{
    trusted?: Opt<boolean>;
    openDraftsMax?: Opt<number>;
    submissionsPer7Days?: Opt<number>;
    uploadRequestsPerHour?: Opt<number>;
    uploadsPer7Days?: Opt<number>;
    updatedAt?: Opt<string>;
  }>;
  effective: Record<string, Opt<number | boolean>>;
  submissions: { at: string }[];
  recentUploads: { at: string; format: string }[];
  uploads: {
    id: string;
    story: string;
    format: string;
    contentType: string;
    sizeBytes: number;
    durationSeconds?: Opt<number>;
    at: string;
    renewedAt?: Opt<string>;
    transcript?: Opt<TranscriptParagraph[]>;
  }[];
  keys: { key: string; status: number; expiresAt: string }[];
}

/** The person's rows, read in their own session. `isAdmin`: by their verified sign-in. */
export async function readHeld(
  person: SurrealQueryable,
  isAdmin: boolean,
): Promise<Held> {
  const results = await runQuery(person, HELD_SQL);
  const held = results.at(-1) as Held;
  // The session opened as this person, so their row exists; checked anyway, fail closed.
  if (!held?.user)
    throw new Error('The signed-in person’s user row is missing');
  return { ...held, effective: withoutAdmins(held.effective, isAdmin) };
}
