import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseQueryError } from '@heisreal/database';
import type {
  BunnyStream,
  StreamVideo,
} from '@heisreal/story-cards/bunny-stream';
import type { SurrealQueryable } from 'surrealdb';
import type { ImageStore } from './bunny-storage';
import { pictureProblem } from './picture-check';
import { realSize } from './real-size';
import { StaleVersionException } from './story-problems';
import {
  errorName,
  picturesUnavailable,
  uploadsUnavailable,
} from './upload-problems';
import type { DraftMedia, RecordedFile, UploadsStore } from './uploads.store';
import { currentEvent } from '@heisreal/logging/event';

/** Uploaded, processing, transcoding, finished, couldn't be encoded, just-in-time stages. */
const ARRIVED = [1, 2, 3, 4, 5, 7, 8];
const ENCODING_FAILED = 5;

function overLimit(format: string, is: 'bigger' | 'longer') {
  const wanted = is === 'bigger' ? 'smaller' : 'shorter';
  return new ConflictException({
    code: 'media_over_limit',
    message: `Your ${format} is ${is} than we can take now. Please upload a ${wanted} one, then submit your story.`,
  });
}

/** Bunny can't read the file, or no longer has the recording it was made of. */
function unreadable(format: string) {
  return new ConflictException({
    code: 'media_failed',
    message: `We couldn’t read that ${format} file. Please upload it again, or try another file.`,
  });
}

/**
 * SubmitStory's checks on a story's files. Its picture, if it has one, passes the picture check
 * (`checkPicture`: `400 image_not_uploaded`; `503 uploads_unavailable` when the zone can't say). A video or
 * audio story's file has arrived at Bunny (`409 media_not_uploaded`), Bunny doesn't already say
 * it can't read it (`409 media_failed`), and it's within the limits in force now (`409
 * media_over_limit`): "new rules apply to everyone" (Joel, 2026-10-30), so a draft started
 * under older limits is checked against today's. Its size is the larger of the declared one and the
 * real one, which Bunny gives as soon as the file has arrived (real-size.ts: `503
 * uploads_unavailable` when it doesn't; REQ-SHR-201). Submit doesn't wait for Bunny to read the file
 * (Joel, 2026-12-29): until then the length checked is the one the browser declared, and the
 * check job that sending opens sends the story back if the real one is over the limit
 * (fn::media::over_limit, which judges the real size again too). A video's picture is checked here like any other, but Bunny shows it only
 * once it has processed the video: the result writer sees to that (apps/workflow video-picture.ts;
 * TL2, Joel, 2026-12-29).
 */
export class SubmitFileChecks {
  constructor(
    private readonly store: UploadsStore,
    private readonly bunny: BunnyStream | null,
    private readonly images: ImageStore | null,
    /** Told of each picture that passed the check: its file is there. */
    private readonly pictureArrived: (path: string) => void,
  ) {}

  /** `until`: when to stop asking Bunny again for the real size (real-size.ts). */
  async check(
    person: SurrealQueryable,
    id: string,
    until: number,
  ): Promise<void> {
    const draft = await this.store.draft(person, id);
    if (draft.imagePath) await this.checkPicture(person, draft.imagePath);
    if (draft.primaryFormat === 'written') return;
    if (!this.bunny) throw uploadsUnavailable();
    await this.checkRecording(person, draft, this.bunny, until);
  }

  /** A video or audio story's file: arrived, readable, within the limits. */
  private async checkRecording(
    person: SurrealQueryable,
    draft: DraftMedia,
    bunny: BunnyStream,
    until: number,
  ): Promise<void> {
    const notUploaded = () =>
      new ConflictException({
        code: 'media_not_uploaded',
        message: `Your ${draft.primaryFormat} hasn’t finished uploading yet. Upload it, then submit your story.`,
      });
    if (!draft.videoId) throw notUploaded();
    const grant = await this.store.recordedFile(person, draft.videoId);
    const video = await bunny.video(draft.videoId);
    // Only a status Bunny documents as "the file is there" counts; anything else (none yet, a
    // failed upload, a status added later) is not uploaded: fail closed.
    if (!grant || !video || !ARRIVED.includes(video.status)) {
      throw notUploaded();
    }
    if (video.status === ENCODING_FAILED) {
      throw unreadable(draft.primaryFormat);
    }
    await this.checkWithinLimits(person, draft, grant, video, bunny, until);
  }

  /**
   * The file within the limits in force now (`409 media_over_limit`): its size first, so a file both
   * too big and too long is called too big, as the database calls it (fn::media::over_limit); then
   * the longest of the lengths known: declared, stored, and Bunny's now.
   * A file already found over a limit is refused for that same reason.
   * An audio story's picture video is judged by its recording's length and size alone: Bunny may
   * round the video up past a limit the recording is within, and its picture adds to its size.
   */
  private async checkWithinLimits(
    person: SurrealQueryable,
    draft: DraftMedia,
    grant: RecordedFile,
    video: StreamVideo,
    bunny: BunnyStream,
    until: number,
  ): Promise<void> {
    const format = draft.primaryFormat;
    if (grant.tooBig) throw overLimit(format, 'bigger');
    if (grant.tooLong) throw overLimit(format, 'longer');
    let noSize: ServiceUnavailableException | undefined;
    try {
      await this.checkSize(person, draft, grant, bunny, until);
    } catch (err) {
      if (!(err instanceof ServiceUnavailableException)) throw err;
      noSize = err;
    }
    const seconds =
      grant.recordingSeconds ??
      Math.max(
        grant.durationSeconds ?? 0,
        grant.lengthSeconds ?? 0,
        Math.ceil(video.length),
      );
    // Bunny may have taken seconds over the size: the limit in force now.
    const { mediaMaxSeconds } = await this.store.limits(person);
    if (seconds > mediaMaxSeconds) throw overLimit(format, 'longer');
    // A length already known to be over is said at once (REQ-SHR-181), not "try again".
    if (noSize) throw noSize;
  }

  /**
   * The person's own upload by the larger of its declared size and the real one Bunny gives now; a
   * picture video by its recording's real size ({@link recordingBytes}).
   */
  private async checkSize(
    person: SurrealQueryable,
    draft: DraftMedia,
    grant: RecordedFile,
    bunny: BunnyStream,
    until: number,
  ): Promise<void> {
    const videoId = draft.videoId as string;
    const most = async () => {
      const now = await this.store.limits(person);
      return grant.format === 'audio' ? now.audioMaxBytes : now.videoMaxBytes;
    };
    if (!grant.pictureVideo && grant.sizeBytes > (await most())) {
      throw overLimit(draft.primaryFormat, 'bigger');
    }
    const bytes = grant.pictureVideo
      ? (grant.recordingBytes ??
        (await this.recordingBytes(person, draft, bunny, until)))
      : Math.max(
          grant.sizeBytes,
          await realSize(bunny, videoId, draft.primaryFormat, until),
        );
    // Read after Bunny answered, which may have taken seconds: the limit in force now.
    const maxBytes = await most();
    if (bytes > maxBytes) {
      currentEvent()?.set({
        upload: { video_id: videoId, bytes, max_bytes: maxBytes },
      });
      throw overLimit(draft.primaryFormat, 'bigger');
    }
  }

  /**
   * The real size of a picture video's recording when none was saved: Bunny's answer while it still
   * has the recording. Once that is gone its size can't be known, so the person is asked to upload it
   * again (`409 media_failed`), which starts afresh.
   */
  private async recordingBytes(
    person: SurrealQueryable,
    draft: DraftMedia,
    bunny: BunnyStream,
    until: number,
  ): Promise<number> {
    const recording = await this.store.recordingOf(
      person,
      draft.videoId as string,
    );
    if (!recording || !(await bunny.video(recording))) {
      throw unreadable(draft.primaryFormat);
    }
    return realSize(bunny, recording, draft.primaryFormat, until);
  }

  /**
   * The picture check at submit (Joel, 2026-10-30: m2-remaining-decisions, the first-bytes picture check, with its extra
   * suggestion; picture-check.ts): reads only the picture's first 40 bytes from the images zone,
   * always (never this instance's memory). Missing, incomplete, not a WebP, not the recorded size
   * or with hidden metadata or animation: `400 image_not_uploaded`, the person adds it again and
   * the story stays a draft. The zone giving no clear answer: `503 uploads_unavailable`, never a
   * pass. A passed picture is marked checked (`processing = 'ready'`) on api-user's own login,
   * which the database allows only for the picture a draft shows now (storyFile_update); it
   * doesn't step the story's version, so the submit that follows is still at the person's
   * `If-Match`. If the picture changed in between, that submit answers `412`.
   */
  private async checkPicture(
    person: SurrealQueryable,
    path: string,
  ): Promise<void> {
    if (!this.images) throw picturesUnavailable();
    const recorded = await this.store.recordedPicture(person, path);
    if (!recorded) throw new StaleVersionException();
    let start;
    try {
      start = await this.images.start(path);
    } catch (err) {
      currentEvent()?.set({
        upload: { image_path: path },
        error: { type: 'ImageCheckUnavailable', code: errorName(err) },
      });
      throw new ServiceUnavailableException({
        code: 'uploads_unavailable',
        message:
          'We couldn’t check your picture just now. Your story is saved; please try again.',
      });
    }
    const problem = pictureProblem(start, recorded);
    if (problem) {
      currentEvent()?.set({
        upload: { image_path: path, image_problem: problem },
      });
      throw new BadRequestException({
        code: 'image_not_uploaded',
        message:
          'Your picture hasn’t finished uploading. Add it again, or remove it, then submit your story.',
      });
    }
    // The stored file is the recorded size (pictureProblem), so this is the zone's own size
    // against the limit in force now (imageMaxBytes, Joel 2026-11-20): a picture added under a
    // higher limit is refused like an unfinished one, with its own words.
    const maxBytes = await this.store.imageMaxBytes(person);
    if (recorded.sizeBytes > maxBytes) {
      currentEvent()?.set({
        upload: {
          image_path: path,
          image_problem: 'over_limit',
          bytes: recorded.sizeBytes,
          max_bytes: maxBytes,
        },
      });
      throw new BadRequestException({
        code: 'image_not_uploaded',
        message:
          'Your picture is larger than we can take now. Add a smaller one, or remove it, then submit your story.',
      });
    }
    this.pictureArrived(path);
    if (recorded.processing === 'ready') return;
    try {
      await this.store.markPictureChecked(path);
    } catch (err) {
      // The story moved on meanwhile (another tab changed its picture or submitted it).
      if (
        err instanceof DatabaseQueryError &&
        err.message.includes('picture_check:')
      ) {
        throw new StaleVersionException();
      }
      throw err;
    }
  }
}
