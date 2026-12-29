import { NotFoundException } from '@nestjs/common';
import {
  type PreparedCommand,
  retryOnConflict,
  runQuery,
  STORY_STATUS,
} from '@heisreal/database';
import type { RecordId, SurrealQueryable } from 'surrealdb';
import type { RecordedPicture } from './picture-check';
import type { UploadLimits, UploadRequest } from './upload-request';

/**
 * The uploads' queries: the person's draft and limits, read in their own session, and the
 * writes only api-user's own login makes (storyFile rows, their renewal, a picture's check).
 */

/** What the uploads read of the person's draft. */
export interface DraftMedia {
  version: number;
  status: string;
  primaryFormat: string;
  videoId?: string;
  imagePath?: string;
}

/** A video or audio file's storyFile row, as recorded when its upload was granted. */
export interface RecordedFile {
  sizeBytes: number;
  durationSeconds?: number;
  format: string;
  /** Its real length, once Bunny has told the result writer. */
  lengthSeconds?: number;
  /** A picture video's recording's real length; absent for the person's own upload. */
  recordingSeconds?: number;
  /** Made by us of an audio story's recording and its picture; no person can upload to it. */
  pictureVideo: boolean;
  /**
   * A picture video's recording's real size, as the result writer saved it (RM1, Joel, 2026-12-29).
   * Absent for the person's own upload, and when none was saved: the recording was checked before
   * sizes were, or the picture video wasn't checked before its recording's row went.
   */
  recordingBytes?: number;
  /** This very file was found too big or too long after it was sent: only another file will do. */
  tooBig: boolean;
  tooLong: boolean;
}

export class UploadsStore {
  constructor(
    /** api-user's own login: only it creates storyFile rows. */
    private readonly service: SurrealQueryable,
  ) {}

  /** The person's own story `id`; `404` if they have none by that id. */
  async draft(person: SurrealQueryable, id: string): Promise<DraftMedia> {
    const [rows] = (await runQuery(
      person,
      `SELECT version, ${STORY_STATUS} AS status, primaryFormat,
         IF mediaFile != NONE { record::id(mediaFile) } AS videoId,
         IF image != NONE { record::id(image.file) } AS imagePath FROM type::record('story', $id)
         WHERE submitter = $auth`,
      { id },
    )) as [DraftMedia[]];
    if (!rows.length) throw new NotFoundException();
    return rows[0];
  }

  async limits(person: SurrealQueryable): Promise<UploadLimits> {
    const [limits] = (await runQuery(
      person,
      'RETURN fn::limits::effective($auth)',
    )) as [UploadLimits];
    return limits;
  }

  /** The largest picture file anyone may add now (the admin's setting, the same for everyone). */
  async imageMaxBytes(person: SurrealQueryable): Promise<number> {
    const [max] = (await runQuery(
      person,
      'RETURN fn::upload::image_limits().maxBytes',
    )) as [number];
    return max;
  }

  /** When the person may next start an upload of `format`; undefined while they may now. */
  async nextAllowedAt(
    person: SurrealQueryable,
    format: UploadRequest['format'],
  ): Promise<string | undefined> {
    const [at] = (await runQuery(
      person,
      'RETURN fn::upload::next_allowed_at($auth, $format)',
      { format },
    )) as [string | null | undefined];
    return at ? new Date(at).toISOString() : undefined;
  }

  /**
   * The file's row renewed (fn::upload::renew): a video's on a resume, a picture's on a
   * replayed request (`videoId` is then its path). It counts as touching the draft. It
   * conflicts with housekeeping deleting the draft as abandoned, so if the deletion wins, the
   * retry finds no draft and answers nothing. Throws the database's refusal as it is.
   */
  async renew(user: RecordId, id: string, videoId: string): Promise<unknown> {
    const [renewed] = await retryOnConflict(
      () =>
        runQuery(
          this.service,
          `RETURN fn::upload::renew(type::record('story', $id), $person, $video)`,
          { id, person: user, video: videoId },
        ),
      { record: `story:${id}` },
    );
    return renewed;
  }

  /**
   * When the link last given out for the file ends (fn::upload::link_ends), the database's time
   * that api-user signs the link with. Throws when the database names none (no such file).
   */
  async linkEnds(key: string): Promise<Date> {
    const [ends] = (await runQuery(
      this.service,
      `RETURN fn::upload::link_ends(type::record('storyFile', $key))`,
      { key },
    )) as [string | Date | null | undefined];
    if (!ends) throw new Error('The database gave no end for the upload link');
    return new Date(ends);
  }

  /**
   * The database's own check that the person has the latest terms of use and testimony
   * consent (plan 4e); throws its refusal as it is.
   */
  async requireTestimony(user: RecordId): Promise<void> {
    await runQuery(
      this.service,
      `RETURN fn::legal::require_testimony($person)`,
      {
        person: user,
      },
    );
  }

  /**
   * A video or audio file's row, read in the person's session. `tooBig` is
   * fn::media::found_over_limit's `too_big`, written out: this server may be live a minute or two
   * before the database has that function.
   */
  async recordedFile(
    person: SurrealQueryable,
    videoId: string,
  ): Promise<RecordedFile | null> {
    const [grant] = (await runQuery(
      person,
      `SELECT sizeBytes, durationSeconds, format,
         lengthSeconds, IF renderOf != NONE { renderOf.lengthSeconds } AS recordingSeconds,
         renderOf != NONE AS pictureVideo,
         IF renderOf != NONE { realSizeBytes ?? renderOf.realSizeBytes } AS recordingBytes,
         processing = 'failed' AND lengthSeconds = NONE AND realSizeBytes != NONE AS tooBig,
         fn::media::found_too_long($this) AS tooLong
       FROM ONLY type::record('storyFile', $v)`,
      { v: videoId },
    )) as [RecordedFile | null];
    return grant;
  }

  /**
   * The person's own recording that the picture video `videoId` was first made of, through any
   * earlier picture videos; null once a row on the way is gone.
   */
  async recordingOf(
    person: SurrealQueryable,
    videoId: string,
  ): Promise<string | null> {
    // Each file is made of an older one, so this ends.
    for (let id = videoId; ;) {
      const [row] = (await runQuery(
        person,
        `SELECT IF renderOf != NONE { <string> record::id(renderOf) } AS madeOf
           FROM ONLY type::record('storyFile', $id)`,
        { id },
      )) as [{ madeOf?: string | null } | null | undefined];
      if (!row) return null;
      if (!row.madeOf) return id;
      id = row.madeOf;
    }
  }

  /** A picture's row, read in the person's session. */
  async recordedPicture(
    person: SurrealQueryable,
    path: string,
  ): Promise<(RecordedPicture & { processing?: string }) | null> {
    const [recorded] = (await runQuery(
      person,
      `SELECT sizeBytes, width, height, processing FROM ONLY type::record('storyFile', $path)`,
      { path },
    )) as [(RecordedPicture & { processing?: string }) | null];
    return recorded;
  }

  /**
   * A passed picture marked checked (`processing = 'ready'`), which the database allows only
   * for the picture a draft shows now (storyFile_update, `picture_check:` otherwise). It doesn't
   * step the story's version.
   */
  async markPictureChecked(path: string): Promise<void> {
    await retryOnConflict(
      () =>
        runQuery(
          this.service,
          `UPDATE type::record('storyFile', $path) SET processing = 'ready'
             WHERE processing = NONE RETURN NONE`,
          { path },
        ),
      { record: `storyFile:${path}` },
    );
  }
}

/** What a granted upload's row records, besides its file's id. */
interface Grant {
  id: string;
  person: RecordId;
  input: UploadRequest;
  version: number;
}

/**
 * A video or audio file's storyFile row, whose event attaches the video to the draft (and, for
 * a video, takes the thumbnail off); it's the story's only version step.
 */
export function videoGrant(videoId: string, g: Grant): PreparedCommand {
  return {
    status: 200,
    statements: `LET $grant = (CREATE ONLY type::record('storyFile', $video) CONTENT {
            story: type::record('story', $id), person: $person, format: $format,
            contentType: $contentType, sizeBytes: $size, durationSeconds: $duration,
            storyVersion: $version
          } RETURN id, storyVersion);
          IF $grant = NONE { THROW 'upload_refused: storyFile row not written' };
          LET $result = { id: $grant.id, version: $grant.storyVersion + 1 };`,
    vars: {
      video: videoId,
      id: g.id,
      person: g.person,
      format: g.input.format,
      contentType: g.input.contentType,
      size: g.input.fileSizeBytes,
      duration: g.input.durationSeconds,
      version: g.version,
    },
  };
}

/** A picture's storyFile row, whose event puts it on the draft with its size. */
export function imageGrant(path: string, g: Grant): PreparedCommand {
  return {
    status: 200,
    statements: `LET $grant = (CREATE ONLY type::record('storyFile', $path) CONTENT {
            story: type::record('story', $id), person: $person, format: 'image',
            contentType: $contentType, sizeBytes: $size, width: $width, height: $height,
            expectedImage: $expected, storyVersion: $version
          } RETURN id, storyVersion);
          IF $grant = NONE { THROW 'upload_refused: storyFile row not written' };
          LET $result = { id: $grant.id, version: $grant.storyVersion + 1 };`,
    vars: {
      path,
      id: g.id,
      person: g.person,
      contentType: g.input.contentType,
      size: g.input.fileSizeBytes,
      width: g.input.width,
      height: g.input.height,
      expected: g.input.expectedImage ?? undefined,
      version: g.version,
    },
  };
}
