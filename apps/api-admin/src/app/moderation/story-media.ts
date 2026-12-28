import {
  ConflictException,
  type HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Module,
} from '@nestjs/common';
import { SURREAL } from '@heisreal/database';
import { ProblemException } from '@heisreal/http';
import { SecretsService } from '@heisreal/secrets';
import {
  BUNNY_STREAM,
  type BunnyStream,
  createBunnyStream,
  type StreamVideo,
  VIDEO_FINISHED,
} from '@heisreal/story-cards/bunny-stream';
import {
  BUNNY_CAPTIONS,
  type BunnyCaptions,
  createBunnyCaptions,
} from '@heisreal/story-cards/captions';
import { syncStoryCaptions } from '@heisreal/story-cards/captions-store';
import { loadImagesZone } from '@heisreal/story-cards/images-zone';
import {
  DEFAULT_STORY_MEDIA_BUDGET_MS,
  discardDeletedStoryMedia,
  STORY_MEDIA_BUDGET_MS,
} from '@heisreal/story-cards/story-media';
import {
  deleteStoryFolder,
  presignStorageUrl,
  storyImageFingerprint,
} from '@heisreal/story-cards/upload-signing';
import type { LogFields } from '@heisreal/logging';
import { currentEvent } from '@heisreal/logging/event';
import type { Surreal } from 'surrealdb';
import { type Fingerprints, type Reviewed, storyChanged } from './decisions';

/**
 * The stories' pictures in the images zone (null when the zone is off here). A stand-in replaces it
 * in the integration tests.
 */
export interface StoryPictures {
  /** Deletes a story's folder, `stories/<id>/`. */
  deleteFolder(folder: string): Promise<void>;
  /** The stored picture's SHA-256, or null if the zone names none (`storyImageFingerprint`). */
  fingerprint(path: string, signal: AbortSignal): Promise<string | null>;
  /** A link to the stored picture itself, for `seconds`. */
  link(path: string, seconds: number): string;
}
export const STORY_PICTURES = Symbol('STORY_PICTURES');

/** How long an approval waits for Bunny's answer about each of the story's files. */
export const PICTURE_CHECK_MS = Symbol('PICTURE_CHECK_MS');
export const DEFAULT_PICTURE_CHECK_MS = 10_000;
/** The review page waits less: it opens without the fingerprints when Bunny is slow or down. */
const PAGE_CHECK_MS = 3_000;

/** What a moderator reads when Bunny shows another picture than the one recorded (Joel). */
export const PICTURE_CHANGED =
  'The picture changed at Bunny. Send it back so the person sends again.';

/** The files a story shows, as an approval reads them. */
export interface StoryFiles {
  /** The database's time, before the files are looked up at Bunny. */
  at: string;
  media?: {
    /** Its id at Bunny Stream. */
    id: string;
    /** A person's video, whose picture api-user recorded; not an audio story's picture video. */
    ownPicture: boolean;
    thumbnailPath?: string | null;
  } | null;
  /** The picture's path in the images zone. */
  image?: string | null;
}

/**
 * A refusal found at the video host, held until the database has had its say (moderation.store.ts,
 * DECIDE_SQL). `raise` throws the problem, with why on the request's event only then.
 */
export class HeldRefusal extends Error {
  constructor(
    private readonly problem: HttpException,
    private readonly why: LogFields = {},
  ) {
    super('Refused for what the video host holds');
  }
  raise(): never {
    currentEvent()?.set(this.why);
    throw this.problem;
  }
}

/**
 * Joel, 2026-11-14: an Admin's Delete removes the story's videos at Bunny Stream and its
 * picture folder in the images zone at once, as the owner's Delete does, with the same
 * shared code and time budget (`discardDeletedStoryMedia`): never failing the Delete.
 */
@Injectable()
export class StoryMedia {
  constructor(
    @Inject(BUNNY_STREAM) private readonly stream: BunnyStream | null,
    @Inject(STORY_PICTURES) private readonly pictures: StoryPictures | null,
    @Inject(STORY_MEDIA_BUDGET_MS) private readonly budgetMs: number,
    @Inject(PICTURE_CHECK_MS) private readonly pictureCheckMs: number,
    @Inject(BUNNY_CAPTIONS) private readonly captions: BunnyCaptions | null,
    @Inject(SURREAL) private readonly db: Surreal,
  ) {}

  /**
   * TC13, TC14 A (owner 2026-12-15): after a moderator's decision is saved, the story's captions
   * at Bunny follow it, in the same request: published (Approve, Show again) puts them there,
   * after deleting any other language Bunny lists; any other state (Send back, Hide,
   * Reject) deletes them. Read from the story as it is now, so it is right whatever the
   * decision. Never fails the decision: a failure is one ERROR line and the nightly run repairs
   * it (TC15 B). Off without the library key (logged at start-up).
   * `takenDown`: the story's video when the decision leaves it unpublished, whose captions go even
   * if the story can't be read (TC18 A); null when the decision publishes it.
   */
  async syncCaptions(storyId: string, takenDown: string | null): Promise<void> {
    await syncStoryCaptions(
      this.db,
      this.captions,
      storyId,
      'moderation',
      takenDown,
    );
  }

  /**
   * SB43: the fingerprints of the files the review page shows, for its `reviewTag`. Read before the
   * page's player or picture loads, so a file replaced later never has the fingerprint named here.
   * Null for a file Bunny is still processing, and when Bunny is off, down or slow: the page opens,
   * and an approval from it is refused until it is opened again.
   */
  async fingerprints(
    video: string | null,
    image: string | null,
  ): Promise<Fingerprints> {
    const { stream, pictures } = this;
    const orNull = async (
      file: 'video' | 'image',
      read: (signal: AbortSignal) => Promise<string | null>,
    ) => {
      try {
        return await this.ask(
          read,
          Math.min(PAGE_CHECK_MS, this.pictureCheckMs),
        );
      } catch (err) {
        const failed = err instanceof Error ? err.name : 'error';
        currentEvent()?.set({ upload: { [`${file}_check_failed`]: failed } });
        return null;
      }
    };
    const [mediaHash, imageHash] = await Promise.all([
      stream && video
        ? orNull('video', async (signal) =>
            finishedHash(await stream.video(video, signal)),
          )
        : null,
      pictures && image
        ? orNull('image', (signal) => pictures.fingerprint(image, signal))
        : null,
    ]);
    return { mediaHash, imageHash };
  }

  /**
   * A link to the stored picture itself, or null when the zone is off here. Moderators get this and
   * not the delivery network's link, so they see the stored file {@link fingerprints} names. The
   * player needs no such link: it plays the stored file (checked on dev).
   */
  pictureLink(path: string, seconds: number): string | null {
    return this.pictures?.link(path, seconds) ?? null;
  }

  /**
   * Why the story's files can't go on the site on the strength of this review, or undefined when
   * they can (SB43; also "approve anyway", which can't get past it, and "show again"):
   * - a file isn't the one the review page showed, is being processed again, or has no fingerprint
   *   here or in the review: `412 stale_version`, after which the page reads the story again;
   * - a person's video whose picture at Bunny isn't the one recorded at send (a picture from an
   *   earlier send that timed out, or another tab): `409 picture_changed_at_bunny`;
   * - Bunny down, too slow ({@link DEFAULT_PICTURE_CHECK_MS}), refusing, or without the video:
   *   `502 bunny_unavailable` (the page says which file, and why); never approved unchecked.
   * Bunny Stream or the images zone off here (no key): a local run or test skips its files' check,
   * as the rest of api-admin's Bunny work is skipped (logged at start-up); a deployed service
   * refuses, as when Bunny is down.
   *
   * The decision is also refused unless the upload links had ended when this look began
   * (`StoryFiles.at`).
   */
  async refusal(
    files: StoryFiles,
    reviewed: Reviewed,
  ): Promise<HeldRefusal | undefined> {
    const { media, image } = files;
    // Other files than the reviewed ones: the database refuses that itself, and a story never goes
    // back to a file it stopped showing.
    if (
      (media?.id ?? null) !== reviewed.media ||
      (image ?? null) !== reviewed.image
    ) {
      return new HeldRefusal(storyChanged());
    }
    const looks = await Promise.allSettled([
      media && this.confirmVideo(media, reviewed.mediaHash),
      image && this.confirmImage(image, reviewed.imageHash),
    ]);
    const failed = looks.find((l) => l.status === 'rejected')?.reason;
    if (failed && !(failed instanceof HeldRefusal)) throw failed;
    return failed;
  }

  private async confirmVideo(
    video: NonNullable<StoryFiles['media']>,
    reviewed: string | null,
  ): Promise<void> {
    const { stream } = this;
    const upload = { video_id: video.id };
    const what = video.ownPicture ? 'video' : 'audio file';
    if (!stream) return skipUnlessDeployed(what, upload);
    const found = await this.askOrRefuse(what, upload, async (signal) => {
      const v = await stream.video(video.id, signal);
      if (!v) throw new Error('Bunny has no such video');
      return v;
    });
    const hash = finishedHash(found);
    if (!hash || hash !== reviewed) {
      throw new HeldRefusal(storyChanged(), {
        upload,
        error: { type: 'ReviewedFileChanged' },
      });
    }
    if (
      video.ownPicture &&
      (!found.thumbnailFileName ||
        video.thumbnailPath !== `${video.id}/${found.thumbnailFileName}`)
    ) {
      throw new HeldRefusal(pictureChanged(), {
        upload,
        error: { type: 'PictureChanged' },
      });
    }
  }

  private async confirmImage(
    path: string,
    reviewed: string | null,
  ): Promise<void> {
    const { pictures } = this;
    const upload = { image_path: path };
    if (!pictures) return skipUnlessDeployed('picture', upload);
    const hash = await this.askOrRefuse('picture', upload, (signal) =>
      pictures.fingerprint(path, signal),
    );
    if (!hash || hash !== reviewed) {
      throw new HeldRefusal(storyChanged(), {
        upload,
        error: { type: 'ReviewedFileChanged' },
      });
    }
  }

  /** `read`'s answer, or `502 bunny_unavailable` when it fails or takes too long. */
  private async askOrRefuse<T>(
    what: CheckedFile,
    upload: LogFields,
    read: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.ask(read, this.pictureCheckMs);
    } catch (err) {
      throw checkUnavailable(
        what,
        upload,
        err instanceof Error ? err.message : 'error',
      );
    }
  }

  /** `read`'s answer, cut off and failed after `ms`. */
  private async ask<T>(
    read: (signal: AbortSignal) => Promise<T>,
    ms: number,
  ): Promise<T> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        read(abort.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            abort.abort();
            reject(new Error(`no answer within ${ms} ms`));
          }, ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  discardDeleted(storyId: string, videos: string[]): Promise<void> {
    return discardDeletedStoryMedia(
      {
        stream: this.stream,
        folders: this.pictures,
        budgetMs: this.budgetMs,
      },
      storyId,
      videos,
    );
  }
}

/** The fingerprint of a video Bunny has finished processing, else null. */
const finishedHash = (video: StreamVideo | null): string | null =>
  video?.status === VIDEO_FINISHED ? (video.originalHash ?? null) : null;

const pictureChanged = () =>
  new ConflictException({
    code: 'picture_changed_at_bunny',
    message: PICTURE_CHANGED,
  });

/** Which of the story's files an approval was checking. */
type CheckedFile = 'video' | 'audio file' | 'picture';

/** `502 bunny_unavailable`, with why (`message`) on the event and for the staff page. */
const checkUnavailable = (
  what: CheckedFile,
  upload: LogFields,
  message: string,
) =>
  new HeldRefusal(
    new ProblemException(
      HttpStatus.BAD_GATEWAY,
      'bunny_unavailable',
      'Bad gateway',
      `The ${what} couldn’t be checked.`,
      undefined,
      { cause: message },
    ),
    { upload, error: { type: 'PictureCheckUnavailable', message } },
  );

/**
 * With Bunny off here, a file can't be checked: fine in a local run or test, refused in a deployed
 * service (Cloud Run sets `K_SERVICE`), where it means a setting is missing.
 */
function skipUnlessDeployed(what: CheckedFile, upload: LogFields): void {
  if (!process.env['K_SERVICE']) return;
  throw checkUnavailable(what, upload, 'Bunny is off here');
}

/**
 * Bunny Stream and the images zone for an Admin's Delete and for the check of the reviewed files:
 * each null (off) without its `BUNNY_*` variables, when the story's files wait for the nightly
 * clean-up, and an approval is refused where the service is deployed.
 */
@Module({
  providers: [
    {
      provide: BUNNY_STREAM,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) =>
        createBunnyStream(
          secrets,
          process.env,
          'Bunny Stream is off (no BUNNY_STREAM_API_KEY_SECRET): deleted stories’ videos wait for the nightly sweep, and videos aren’t checked before approval',
        ),
    },
    {
      provide: STORY_PICTURES,
      inject: [SecretsService],
      useFactory: async (
        secrets: SecretsService,
      ): Promise<StoryPictures | null> => {
        const zone = await loadImagesZone(secrets);
        if (!zone) {
          new Logger('StoryPictures').warn(
            'The images zone is off (no BUNNY_STORAGE_PASSWORD_SECRET): deleted stories’ folders wait for housekeeping, and pictures aren’t checked before approval',
          );
          return null;
        }
        return {
          deleteFolder: (folder) => deleteStoryFolder(zone, folder),
          fingerprint: (path, signal) =>
            storyImageFingerprint(zone, path, signal),
          link: (path, seconds) =>
            presignStorageUrl(zone, {
              method: 'GET',
              key: path,
              expiresIn: seconds,
            }),
        };
      },
    },
    {
      provide: STORY_MEDIA_BUDGET_MS,
      useValue: DEFAULT_STORY_MEDIA_BUDGET_MS,
    },
    { provide: PICTURE_CHECK_MS, useValue: DEFAULT_PICTURE_CHECK_MS },
    {
      provide: BUNNY_CAPTIONS,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => createBunnyCaptions(secrets),
    },
    StoryMedia,
  ],
  exports: [StoryMedia],
})
export class StoryMediaModule {}
