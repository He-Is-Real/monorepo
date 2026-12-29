import {
  DatabaseQueryError,
  IS_DRAFT,
  OWNER_FILE_FIELDS,
  retryOnConflict,
  runQuery,
  STORY_STATUS,
  SUBMISSION_SETTINGS_SQL,
  type SubmissionSettings,
} from '@heisreal/database';
import type { TranscriptParagraph } from '@heisreal/contracts/transcript';
import { recordKey } from '@heisreal/http';
import type { SurrealQueryable } from 'surrealdb';
import {
  groupThemes,
  type MediaUrls,
  type ThemeCategory,
  type ThemeRef,
  THEMES_SQL,
  type ThemeRow,
} from '@heisreal/story-cards';
import { type Agreement, agreementOf } from '../account/agreements';
import { StaleVersionException } from './story-problems';

/** The contract's `StoryMine` (components.yaml). */
export interface StoryMine {
  id: string;
  version: number;
  slug: string;
  status: string;
  /**
   * Part 1a: `unusable` while its video or audio file can't be used (fn::story::file_unusable),
   * worked out from the current file, never stored.
   */
  mediaProblem: 'unusable' | null;
  /**
   * Part 1a (Joel, 2026-11-14): while the story is still where the system sent it
   * back because a file couldn't be used (its current status entry is fileUnusable), which file:
   * `recording` (its video or audio) or `picture` (an audio story's picture video). Worked out from
   * the status history, never stored on the story: null once it is sent again. With
   * `mediaProblem` null, the new file is in: "Ready to send again".
   */
  unusableFile: 'recording' | 'picture' | null;
  /**
   * TL1 (Joel, 2026-12-29): why that file couldn't be used, `unreadable` (Bunny couldn't process
   * it) or `too_long` (its real length is over the limit); null whenever `unusableFile` is.
   */
  unusableReason: 'unreadable' | 'too_long' | null;
  title: string;
  body: string | null;
  bylineName: string | null;
  primaryFormat: string;
  media: {
    format: string;
    /** The owner's own player link, on GetStory only, once Bunny has processed the file. */
    playbackUrl: string | null;
    thumbnailUrl: string | null;
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
    processing: string | null;
  }[];
  /** A written story's image or an audio story's picture (M2 plan PR 10), signed for its owner. */
  image: {
    url: string | null;
    width: number;
    height: number;
    /** Its file's path in the images zone: what RequestUpload's `expectedImage` names. */
    path: string;
    /**
     * Whether its file has arrived (GetStory checks the storage zone; Codex #140 round 3). null
     * where it isn't checked: a list, or with image uploads off.
     */
    uploaded: boolean | null;
  } | null;
  themes: ThemeRef[];
  rejectionFeedback: string | null;
  /** Hidden by a moderator: the person sees "Taken down by our team". */
  takenDown: boolean;
  submittedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** When housekeeping deletes it: a draft, a story being edited after it was sent, or a rejected story (fn::story::deletes_at). */
  deletesAt: string | null;
  /**
   * Plan 4e: the social media sharing consent ticked for this story at the end of its upload
   * (its version, and when); null if the box wasn't ticked.
   */
  socialMediaSharingConsent: Agreement | null;
}

/** GetStory's answer: the story with the transcript of the file it uses now (REQ-TRN-026). */
export type StoryMineRead = StoryMine & {
  transcript: TranscriptParagraph[] | null;
};

/** The contract's `SubmissionLimits`: what the submit page shows and checks. */
export interface SubmissionLimits {
  storyText: { min: number; max: number };
  themes: { min: number; max: number };
  openDrafts: { max: number | null; open: number };
  submissions: {
    per7Days: number | null;
    usedIn7Days: number;
    nextAvailableAt: string | null;
  };
  uploads: {
    videoMaxBytes: number;
    audioMaxBytes: number;
    maxDurationSeconds: number;
    /** One picture's file (the setting; the same for everyone, trusted too). */
    imageMaxBytes: number;
    perHour: number;
    per7Days: number | null;
    usedIn7Days: number;
    nextAvailableAt: string | null;
  };
}

interface RawStory {
  /** `story:<id>` (STORY_FIELDS' storyRef). */
  storyRef: string;
  version: number;
  slug: string;
  status: string;
  mediaProblem?: string | null;
  unusableFile?: string | null;
  unusableReason?: string | null;
  title: string;
  body?: string | null;
  bylineName?: string | null;
  primaryFormat: string;
  themeRefs: string[];
  media?: {
    format: string;
    bunnyVideoId?: string | null;
    thumbnailPath?: string | null;
    width?: number | null;
    height?: number | null;
    durationSeconds?: number | null;
    processing?: string | null;
  }[];
  image?: { path: string; width: number; height: number } | null;
  rejectionFeedback?: string | null;
  takenDown?: boolean | null;
  submittedAt?: string | null;
  approvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  deletesAt?: string | null;
  sharingVersion?: number | null;
  sharingAt?: string | null;
}

/**
 * What its owner sees of a story's status log, in their own session (they read their own
 * entries, never who moderated): the real status (a hidden story shows as hidden), the
 * moderator's note while the story is sent back for changes or rejected ("What our team said"),
 * whether a moderator took it down ("Taken down by our team") and their reason (Joel
 * 2026-11-14: shown like a sent-back note),
 * the first time it was sent and the first publication's. A story being edited that was never sent
 * (no `submittedAt`) is a "Draft". GetStory and "download my data" (my-data.ts).
 */
export const OWNER_STATUS_FIELDS = `
  ${STORY_STATUS} AS status,
  IF currentStatus.action IN ['changesRequested', 'rejected', 'hiddenByModerator'] {
    currentStatus.comment
  }
    AS rejectionFeedback,
  currentStatus.action = 'hiddenByModerator' AS takenDown,
  array::min(SELECT VALUE at FROM storyStatusLog WHERE story = $parent.id AND action = 'sent')
    AS submittedAt,
  array::min(SELECT VALUE publishedAt FROM storyStatusLog
    WHERE story = $parent.id AND status = 'approved') AS approvedAt`;

/**
 * The id as `storyRef`: in a person's session, an alias named `id` changed what `id` meant to the
 * other fields (SurrealDB 3.2.4).
 */
const STORY_FIELDS = `version, slug, title,
  body, bylineName, primaryFormat, themeRefs.map(|$t| <string> $t) AS themeRefs,
  ${OWNER_FILE_FIELDS}, ${OWNER_STATUS_FIELDS},
  createdAt, updatedAt, fn::story::deletes_at(id) AS deletesAt,
  IF socialMediaSharingConsent != NONE { record::id(socialMediaSharingConsent) } AS sharingVersion,
  socialMediaSharingConsentAgreedAt AS sharingAt,
  IF fn::story::file_unusable($this) { 'unusable' } AS mediaProblem,
  IF currentStatus.action = 'fileUnusable' { currentStatus.unusableFile } AS unusableFile,
  currentStatus.unusableReason AS unusableReason,
  <string> id AS storyRef`;

/**
 * Read in the person's own session: api-user's login can't read an unpublished file's transcript
 * (RR17). Up to 200,000 characters, so only GetStory reads it.
 */
const TRANSCRIPT_FIELD =
  'IF mediaFile != NONE { mediaFile.transcript } AS transcript';

const iso = (d: string | null | undefined) =>
  d ? new Date(d).toISOString() : null;
/**
 * The person's own stories, read in their own database session (so the database checks
 * ownership), and the limits the submit page shows. The commands that change a story are in
 * story-commands.store.ts.
 */
export class StoryStore {
  constructor(
    private readonly person: SurrealQueryable,
    /**
     * Signs the draft's image for its owner; its URL is null without it. GetStory's also
     * signs the owner's own video or audio and its thumbnail ({@link get}).
     */
    private readonly urls?: Pick<
      MediaUrls,
      'imageUrl' | 'playbackUrl' | 'thumbnailUrl'
    >,
  ) {}

  /** Every category and its themes, highlighted or not (themes plan v3), in their order. */
  async themes(): Promise<ThemeCategory[]> {
    const [categories, themes] = (await runQuery(this.person, THEMES_SQL)) as [
      { id: string; name: string }[],
      ThemeRow[],
    ];
    return groupThemes(categories, themes);
  }

  /**
   * GetStory: with the owner's own player and thumbnail links once Bunny has processed the file
   * (M3 plan PR 2, P1b-2: their preview), never in the list; null while it's still processing.
   * With its file's transcript, once it has one (REQ-TRN-026).
   */
  async get(id: string): Promise<StoryMineRead | undefined> {
    const row = await this.row(id, `${STORY_FIELDS}, ${TRANSCRIPT_FIELD}`);
    if (!row) return undefined;
    const [{ themeRefCount: _, ...mine }] = await this.withThemes([row], true);
    return { ...mine, transcript: row.transcript ?? null };
  }

  /**
   * The story, with how many themes it links (more than `themes` if one no longer exists). The
   * owner's own only: everyone reads published stories, so every owner read and command
   * lookup asks for `submitter = $auth` itself (Codex, B1 round 1).
   */
  async read(
    id: string,
  ): Promise<(StoryMine & { themeRefCount: number }) | undefined> {
    const row = await this.row(id, STORY_FIELDS);
    return row && (await this.withThemes([row]))[0];
  }

  private async row(
    id: string,
    fields: string,
  ): Promise<
    (RawStory & { transcript?: TranscriptParagraph[] | null }) | undefined
  > {
    const [rows] = (await runQuery(
      this.person,
      `SELECT ${fields} FROM type::record('story', $id) WHERE submitter = $auth`,
      { id },
    )) as [(RawStory & { transcript?: TranscriptParagraph[] | null })[]];
    return rows[0];
  }

  /** Newest first (by creation, then id); `cursor` = the last row's position. */
  async list(
    status: string | undefined,
    limit: number,
    cursor: { createdAt: string; id: string } | undefined,
  ): Promise<{ data: StoryMine[]; next?: { createdAt: string; id: string } }> {
    const where = [
      'submitter = $auth',
      ...(status ? [`${STORY_STATUS} = $status`] : []),
      ...(cursor
        ? [
            '(createdAt < <datetime> $c OR (createdAt = <datetime> $c AND id < <record> $cid))',
          ]
        : []),
    ].join(' AND ');
    const [rows] = (await runQuery(
      this.person,
      `SELECT ${STORY_FIELDS}, id, createdAt AS rawCreatedAt FROM story WHERE ${where}
         ORDER BY createdAt DESC, id DESC LIMIT $limit`,
      {
        status,
        c: cursor?.createdAt,
        cid: cursor ? `story:${cursor.id}` : undefined,
        limit: limit + 1,
      },
    )) as [(RawStory & { rawCreatedAt: string })[]];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: (await this.withThemes(page)).map(
        ({ themeRefCount: _, ...mine }) => mine,
      ),
      next:
        rows.length > limit && last
          ? { createdAt: last.rawCreatedAt, id: recordKey(last.storyRef) }
          : undefined,
    };
  }

  /** The settings in force, read in the person's session (everyone reads them). */
  async settings(): Promise<SubmissionSettings> {
    const [set] = (await runQuery(this.person, SUBMISSION_SETTINGS_SQL)) as [
      SubmissionSettings,
    ];
    return set;
  }

  /** What the submit page shows: the settings' text and theme limits, and the person's own. */
  async limits(): Promise<SubmissionLimits> {
    // The weekly uploads count video and audio only: pictures never count (Joel, 2026-10-30).
    const results = (await runQuery(
      this.person,
      `RETURN fn::settings::submission();
       RETURN fn::limits::effective($auth);
       RETURN count(SELECT id FROM story WHERE submitter = $auth AND ${IS_DRAFT});
       RETURN fn::story::next_submission_at($auth);
       RETURN fn::upload::next_allowed_at($auth, 'video');
       RETURN count(SELECT id FROM submissionLog WHERE person = $auth AND at > time::now() - 7d);
       RETURN count(SELECT id FROM uploadLog
         WHERE person = $auth AND format != 'image' AND at > time::now() - 7d);`,
    )) as [
      SubmissionSettings,
      {
        openDraftsMax?: number | null;
        submissionsPer7Days?: number | null;
        uploadRequestsPerHour: number;
        uploadsPer7Days?: number | null;
        videoMaxBytes: number;
        audioMaxBytes: number;
        mediaMaxSeconds: number;
      },
      number,
      string | null | undefined,
      string | null | undefined,
      number,
      number,
    ];
    const [set, mine, open, next, nextUpload, submitted, uploaded] = results;
    return {
      storyText: { min: set.storyTextMin, max: set.storyTextMax },
      themes: { min: set.themesMin, max: set.themesMax },
      openDrafts: { max: mine.openDraftsMax ?? null, open },
      submissions: {
        per7Days: mine.submissionsPer7Days ?? null,
        usedIn7Days: submitted,
        nextAvailableAt: next ? new Date(next).toISOString() : null,
      },
      uploads: {
        videoMaxBytes: mine.videoMaxBytes,
        audioMaxBytes: mine.audioMaxBytes,
        maxDurationSeconds: mine.mediaMaxSeconds,
        imageMaxBytes: set.imageMaxBytes,
        perHour: mine.uploadRequestsPerHour,
        per7Days: mine.uploadsPer7Days ?? null,
        usedIn7Days: uploaded,
        nextAvailableAt: nextUpload ? new Date(nextUpload).toISOString() : null,
      },
    };
  }

  /** When the person may next send a story for review; undefined while they may now. */
  async nextSubmissionAt(): Promise<string | undefined> {
    const [at] = (await runQuery(
      this.person,
      'RETURN fn::story::next_submission_at($auth)',
    )) as [string | null | undefined];
    return at ? new Date(at).toISOString() : undefined;
  }

  /** The themes of the stories' themeRefs, in each story's order (a deleted one left out). */
  private async withThemes(
    rows: RawStory[],
    ownMedia = false,
  ): Promise<(StoryMine & { themeRefCount: number })[]> {
    const refs = [...new Set(rows.flatMap((r) => r.themeRefs))];
    const [themes] = refs.length
      ? ((await runQuery(
          this.person,
          `SELECT <string> id AS ref, record::id(id) AS id, name
             FROM $refs.map(|$r| <record> $r)`,
          { refs },
        )) as [(ThemeRef & { ref: string })[]])
      : [[] as (ThemeRef & { ref: string })[]];
    const byRef = new Map(
      themes.map(({ ref, ...theme }) => [ref, theme satisfies ThemeRef]),
    );
    return rows.map((r) => ({
      id: recordKey(r.storyRef),
      version: r.version,
      slug: r.slug,
      status: r.status,
      mediaProblem: r.mediaProblem === 'unusable' ? 'unusable' : null,
      unusableFile:
        r.unusableFile === 'recording' || r.unusableFile === 'picture'
          ? r.unusableFile
          : null,
      unusableReason:
        r.unusableReason === 'unreadable' || r.unusableReason === 'too_long'
          ? r.unusableReason
          : null,
      title: r.title,
      body: r.body ?? null,
      bylineName: r.bylineName ?? null,
      primaryFormat: r.primaryFormat,
      media: (r.media ?? []).map((m) => {
        // The story points only at its own file (story_files), so this signs nobody else's.
        const signed = ownMedia && m.processing === 'ready';
        return {
          format: m.format,
          playbackUrl: signed
            ? (this.urls?.playbackUrl(m.bunnyVideoId) ?? null)
            : null,
          thumbnailUrl: signed
            ? (this.urls?.thumbnailUrl(m.bunnyVideoId, m.thumbnailPath) ?? null)
            : null,
          width: m.width ?? null,
          height: m.height ?? null,
          durationSeconds: m.durationSeconds ?? null,
          processing: m.processing ?? null,
        };
      }),
      image: r.image
        ? {
            url: this.urls?.imageUrl(r.image.path) ?? null,
            width: r.image.width,
            height: r.image.height,
            path: r.image.path,
            uploaded: null,
          }
        : null,
      themes: r.themeRefs.flatMap((ref) => byRef.get(ref) ?? []),
      themeRefCount: r.themeRefs.length,
      rejectionFeedback: r.rejectionFeedback ?? null,
      takenDown: r.takenDown === true,
      submittedAt: iso(r.submittedAt),
      approvedAt: iso(r.approvedAt),
      createdAt: iso(r.createdAt) as string,
      updatedAt: iso(r.updatedAt) as string,
      deletesAt: iso(r.deletesAt),
      socialMediaSharingConsent: agreementOf(r.sharingVersion, r.sharingAt),
    }));
  }
}

// A video story's picture at Bunny (video-picture.ts): what api-user's own login recorded, and its write.

/** The picture recorded as the video's (`thumbnailOf`), and the thumbnail file Bunny showed then. */
export async function readVideoPicture(
  service: SurrealQueryable,
  videoId: string,
): Promise<{ picture?: string | null; path?: string | null } | undefined> {
  const [recorded] = (await runQuery(
    service,
    `SELECT IF thumbnailOf != NONE { record::id(thumbnailOf) } AS picture, thumbnailPath AS path
       FROM ONLY type::record('storyFile', $video)`,
    { video: videoId },
  )) as [{ picture?: string | null; path?: string | null } | undefined];
  return recorded;
}

/**
 * api-user's one write to the video's row: its `thumbnailPath`, and its `thumbnailOf`
 * when `picture` is given (null: Bunny's own frame). Only a path that changes is written.
 */
export async function recordVideoPicture(
  service: SurrealQueryable,
  videoId: string,
  {
    picture,
    thumbnailPath,
  }: { picture?: string | null; thumbnailPath: string },
): Promise<void> {
  try {
    await retryOnConflict(
      () =>
        runQuery(
          service,
          `UPDATE type::record('storyFile', $video)
           SET thumbnailOf = IF !$setPicture { thumbnailOf }
               ELSE IF $picture = NONE { NONE } ELSE { type::record('storyFile', $picture) },
             thumbnailPath = $thumbnailPath
           WHERE thumbnailPath != $thumbnailPath OR $setPicture
           RETURN NONE`,
          {
            video: videoId,
            setPicture: picture !== undefined,
            picture: picture ?? undefined,
            thumbnailPath,
          },
        ),
      { record: `storyFile:${videoId}` },
    );
  } catch (err) {
    // The story moved on meanwhile (another tab changed its picture or sent it).
    if (
      err instanceof DatabaseQueryError &&
      err.message.includes('picture_set:')
    ) {
      throw new StaleVersionException();
    }
    throw err;
  }
}
