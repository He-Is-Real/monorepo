import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseQueryError } from '@heisreal/database';
import type { MediaUrls } from '@heisreal/story-cards';
import type {
  BunnyStream,
  StreamVideo,
} from '@heisreal/story-cards/bunny-stream';
import type { SurrealQueryable } from 'surrealdb';
import type { ImageStore } from './bunny-storage';
import { pictureProblem } from './picture-check';
import { StaleVersionException } from './story-problems';
import {
  errorName,
  picturesUnavailable,
  uploadsUnavailable,
} from './upload-problems';
import type { DraftMedia, RecordedFile, UploadsStore } from './uploads.store';
import { setVideoPicture } from './video-picture';
import { currentEvent } from '@heisreal/logging/event';

/** Uploaded, processing, transcoding, finished, couldn't be encoded, just-in-time stages. */
const ARRIVED = [1, 2, 3, 4, 5, 7, 8];
const ENCODING_FAILED = 5;

/**
 * SubmitStory's checks on a story's files. Its picture, if it has one, passes the picture check
 * (`checkPicture`: `400 image_not_uploaded`; `503 uploads_unavailable` when the zone can't say). A video or
 * audio story's file has arrived at Bunny (`409 media_not_uploaded`), Bunny could
 * read it (`409 media_failed`), and it's within the limits in force now (`409
 * media_over_limit`): "new rules apply to everyone" (Joel, 2026-10-30), so a draft started
 * under older limits is checked against today's. Last, a video's picture is set at Bunny
 * (video-picture.ts: `400 image_not_uploaded` if Bunny doesn't take it; Joel, 2026-11-17).
 */
export class SubmitFileChecks {
  constructor(
    private readonly store: UploadsStore,
    /** api-user's own login: sets a video's picture at submit. */
    private readonly service: SurrealQueryable,
    private readonly bunny: BunnyStream | null,
    private readonly images: ImageStore | null,
    /** Signs the link Bunny fetches a video's picture through, at submit (video-picture.ts). */
    private readonly urls: MediaUrls | null,
    /** Told of each picture that passed the check: its file is there. */
    private readonly pictureArrived: (path: string) => void,
  ) {}

  async check(person: SurrealQueryable, id: string): Promise<void> {
    const draft = await this.store.draft(person, id);
    if (draft.imagePath) await this.checkPicture(person, draft.imagePath);
    if (draft.primaryFormat === 'written') return;
    if (!this.bunny) throw uploadsUnavailable();
    await this.checkRecording(person, draft, this.bunny);
  }

  /** A video or audio story's file: arrived, readable, within the limits; a video's picture set. */
  private async checkRecording(
    person: SurrealQueryable,
    draft: DraftMedia,
    bunny: BunnyStream,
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
      throw new ConflictException({
        code: 'media_failed',
        message: `We couldn’t read that ${draft.primaryFormat} file. Please upload it again, or try another file.`,
      });
    }
    // The length is Bunny's own once it has read the file; until then the declared one can't be
    // trusted (the TUS link binds neither size nor length), so submit waits for it.
    if (!(video.length > 0)) {
      throw new ConflictException({
        code: 'media_processing',
        message: `We’re still checking your ${draft.primaryFormat}. Please try again in a minute.`,
      });
    }
    await this.checkWithinLimits(person, draft, grant, video);
    // A video's picture goes to Bunny now, or the story isn't sent (Joel, 2026-11-17).
    if (grant.format === 'video') {
      await setVideoPicture({
        service: this.service,
        bunny,
        urls: this.urls,
        videoId: draft.videoId,
        picture: draft.imagePath,
        before: video,
      });
    }
  }

  /** The file within the limits in force now, by Bunny's own length (`409 media_over_limit`). */
  private async checkWithinLimits(
    person: SurrealQueryable,
    draft: DraftMedia,
    grant: RecordedFile,
    video: StreamVideo,
  ): Promise<void> {
    const limits = await this.store.limits(person);
    const maxBytes =
      grant.format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
    const seconds = Math.max(
      grant.durationSeconds ?? 0,
      Math.ceil(video.length),
    );
    if (grant.sizeBytes > maxBytes || seconds > limits.mediaMaxSeconds) {
      throw new ConflictException({
        code: 'media_over_limit',
        message: `Your ${draft.primaryFormat} is ${
          grant.sizeBytes > maxBytes ? 'bigger' : 'longer'
        } than we can take now. Please upload a ${
          grant.sizeBytes > maxBytes ? 'smaller' : 'shorter'
        } one, then submit your story.`,
      });
    }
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
