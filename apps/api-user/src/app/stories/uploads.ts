import { randomBytes } from 'node:crypto';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import {
  IdempotencyKeyReusedError,
  type IdempotencyScope,
  type IdempotentResponse,
  type PreparedCommand,
  runIdempotent,
} from '@heisreal/database';
import type { RecordId, SurrealQueryable } from 'surrealdb';
import { recordKey } from '@heisreal/http';
import type { ImageStore, SignedImageUpload } from './bunny-storage';
import type {
  BunnyStream,
  SignedUpload,
} from '@heisreal/story-cards/bunny-stream';
import { StaleVersionException, storyLocked } from './story-problems';
import { agreementRefusalOf } from '../account/agreements';
import { currentEvent, note } from '@heisreal/logging/event';
import {
  checkImage,
  checkMediaFile,
  invalid,
  type UploadRequest,
} from './upload-request';
import {
  definite,
  errorName,
  grantRefusal,
  imageChanged,
  limitReached,
  nothingToResume,
  picturesUnavailable,
  renewRefusal,
  uploadsUnavailable,
} from './upload-problems';
import {
  type DraftMedia,
  imageGrant,
  UploadsStore,
  videoGrant,
} from './uploads.store';
import { nextUploadAt, type Uploader } from './upload-limits.store';
import { SubmitFileChecks } from './submit-file-checks';

/**
 * Video and audio uploads (M2 plan PR 7): RequestUpload, and the checks
 * SubmitStory makes on a video or audio story's file (submit-file-checks.ts).
 *
 * - api-user creates the video at Bunny (title = the story id), then on its own login records
 *   its storyFile row, whose event points the person's draft at it in the same write:
 *   the browser never names a video, and the TUS link it gets binds only that video.
 * - One video per draft: a new file replaces the draft's video, and the old one is deleted at
 *   Bunny at once (nobody reviewed it). A new video's row also takes the story's thumbnail off in
 *   the same write (storyFile_attach; thumbnail crop, Joel 2026-11-22), so the answer
 *   means "and the thumbnail is gone"; its file is tidied up as a removed picture's is. A resume signs the draft's own video again, only while
 *   nothing has arrived for it, and only once its row's renewal commits: that counts as
 *   touching the draft, so housekeeping doesn't delete it as abandoned.
 * - The TUS link bounds neither size nor type, so the person's limits (admin
 *   settings) are checked before anything is created at Bunny, by the database again when the
 *   row is written, and at submit with the limits in force then and Bunny's own length and size.
 *
 * Images (M2 plan PR 10): a written story's image, an audio story's picture or a
 * video's own thumbnail (Joel, 2026-10-30; shown instead of Bunny's, and set at Bunny when the
 * story is sent: video-picture.ts, Joel 2026-11-17). The
 * browser re-encodes it to WebP without metadata and sends its size, and pixel size;
 * api-user picks its path, `stories/<story id>/<random>.webp`, records its storyFile row (whose
 * event points the draft at it) and signs an S3 presigned PUT binding that path, the type and the
 * exact size. Nothing is made at Bunny before the row, so a refusal leaves nothing behind. A
 * replaced picture's file is never deleted here: its row is detached, and housekeeping deletes it
 * once its PUT link can no longer be used (docs/runbooks/media.md).
 */

/** The contract's `UploadTarget`: a TUS link for a video or audio file, or an image's PUT. */
export type UploadTarget =
  | (SignedUpload & {
      id: string;
      version: number;
      provider: 'bunny_tus';
      method: 'POST';
    })
  | (SignedImageUpload & {
      id: string;
      version: number;
      provider: 'bunny_s3';
      method: 'PUT';
      /** The picture's path, as `StoryMine.image.path`. */
      path: string;
    });

/** RequestUpload's Idempotency-Key, its request's hash and the deadline for attempts. */
interface Idempotency {
  key: string;
  requestHash: string;
  deadline?: number;
}

type Outcome = { response: IdempotentResponse; replayed: boolean };

/** Bunny statuses (bunny-stream.ts): nothing uploaded yet, and an upload that failed. */
const NOT_UPLOADED = [0, 6];

/** Story states (Joel, 2026-11-11): files change only while the story is being edited. */
const EDITABLE = ['editing'];

/** How many arrived pictures each instance remembers (GetStory skips the zone for them). */
const ARRIVED_REMEMBERED = 10_000;

/** A replayed picture request for a picture no longer on the story (409). */
function pictureGone() {
  return new ConflictException({
    code: 'nothing_to_resume',
    message:
      'That picture is no longer on your story. Choose it again to add it.',
  });
}

export class Uploads {
  /**
   * Pictures this instance has seen arrive. A path is only ever written once (its PUT is one use,
   * and a new picture gets a new path), and its file goes only with its story, so once there it
   * stays there for as long as anyone can read the story: no need to ask the zone again. Oldest
   * forgotten first, past ARRIVED_REMEMBERED.
   */
  private readonly arrived = new Set<string>();
  private readonly store: UploadsStore;
  private readonly submitChecks: SubmitFileChecks;

  constructor(
    /** api-user's own login: only it creates storyFile rows. */
    private readonly service: SurrealQueryable,
    private readonly bunny: BunnyStream | null,
    private readonly images: ImageStore | null = null,
  ) {
    this.store = new UploadsStore(service);
    this.submitChecks = new SubmitFileChecks(
      this.store,
      bunny,
      images,
      (path) => this.remember(path),
    );
  }

  private stream(): BunnyStream {
    if (!this.bunny) throw uploadsUnavailable();
    return this.bunny;
  }

  private imageStore(): ImageStore {
    if (!this.images) throw picturesUnavailable();
    return this.images;
  }

  /**
   * RequestUpload on the person's draft `id` at version `ifMatch`, once per Idempotency-Key:
   * a new file's row is counted against the person's upload limits, so a retry after a lost
   * answer replays the same video and version instead of starting (and counting) another.
   */
  async request(
    person: SurrealQueryable,
    uploader: Uploader,
    id: string,
    ifMatch: number,
    input: UploadRequest,
    idempotency: Idempotency,
  ): Promise<UploadTarget> {
    if (input.format === 'image') {
      return this.requestImage(
        person,
        uploader,
        id,
        ifMatch,
        input,
        idempotency,
      );
    }
    const { user } = uploader;
    const bunny = this.stream();
    if (input.resume) {
      const draft = await this.checkDraft(person, id, ifMatch, input);
      // The same video again, for a new link (after a reload, or once the last one expired).
      await this.checkResumable(person, id, draft.videoId);
      await this.renew(user, id, draft.videoId as string);
      return this.target(bunny, id, draft.version, draft.videoId as string);
    }

    const scope = scopeOf(user, idempotency);
    // Made at Bunny once, on the first attempt that gets that far; a conflict's retry reuses it.
    let videoId: string | undefined;
    let replaced: string | undefined;
    const prepare = async (): Promise<PreparedCommand> => {
      const draft = await this.checkDraft(person, id, ifMatch, input);
      const availableAt = await nextUploadAt(
        person,
        uploader.isAdmin,
        input.format,
      );
      if (availableAt) throw limitReached(availableAt);
      videoId ??= await bunny.createVideo(id);
      replaced = draft.videoId;
      return videoGrant(videoId, {
        id,
        uploader,
        input,
        version: ifMatch,
      });
    };

    let outcome: Outcome;
    try {
      outcome = await runIdempotent(
        this.service,
        scope,
        idempotency.requestHash,
        prepare,
        { deadline: idempotency.deadline },
      );
    } catch (err) {
      if (definite(err)) {
        // The database answered: nothing was written, so the video made for it is nobody's.
        if (videoId) await this.discard(videoId, 'a refused upload');
        throw await this.refusal(err, person, input.format);
      }
      // No answer (a lost connection, a timeout): the row may have committed with the video
      // on the draft. Never delete it; look the key up again, which commits with the row.
      outcome = await this.reconcile(
        scope,
        idempotency.requestHash,
        videoId,
        err,
      );
    }
    const granted = recordKey(outcome.response.id);
    const version = outcome.response.version ?? ifMatch + 1;
    if (!outcome.replayed || granted === videoId) {
      // This request's own row: the draft's previous file was replaced before anyone
      // reviewed it, so it goes at once (M2 plan PR 7).
      if (replaced && replaced !== granted) {
        await this.discard(replaced, 'a replaced video');
      }
    } else {
      await this.checkReplayedVideo(person, user, id, input, videoId, granted);
    }
    return this.target(bunny, id, version, granted);
  }

  /**
   * Another attempt with this key had committed first, with video `granted`. A replay signs a
   * link only as a resume would: the story still editable, the video still its file, and nothing
   * arrived for it yet. Never a link once it's submitted, nor for a file the limits in force now
   * refuse (its version may be stale; its file may not).
   */
  private async checkReplayedVideo(
    person: SurrealQueryable,
    user: RecordId,
    id: string,
    input: UploadRequest,
    videoId: string | undefined,
    granted: string,
  ) {
    if (videoId && videoId !== granted) {
      // A racing retry's video committed first: ours is unused.
      await this.discard(videoId, 'an unused video');
    }
    checkMediaFile(input, await this.store.limits(person));
    await this.checkResumable(person, id, granted);
    await this.renew(user, id, granted);
  }

  /**
   * RequestUpload for an image (M2 plan PR 10), once per Idempotency-Key like a video's: its
   * row counts towards the hourly upload limit (never the weekly one: Joel, 2026-10-30), so a
   * retry after a lost answer replays the same path. The path is picked here, never by the browser, and the row's event puts it on
   * the draft with its size. A replay signs the same path again only while it's
   * still the story's image and the story editable; the PUT is one use (`If-None-Match: *`), so
   * a file already there can't be replaced, and the picture still within the largest picture file
   * in force then (imageMaxBytes).
   */
  private async requestImage(
    person: SurrealQueryable,
    uploader: Uploader,
    id: string,
    ifMatch: number,
    input: UploadRequest,
    idempotency: Idempotency,
  ): Promise<UploadTarget> {
    const images = this.imageStore();
    const { user } = uploader;
    const scope = scopeOf(user, idempotency);
    const path = `stories/${id}/${randomBytes(16).toString('hex')}.webp`;
    const prepare = async (): Promise<PreparedCommand> => {
      const draft = await this.checkDraft(person, id, ifMatch, input);
      // The database checks it again in the row's write (image_changed).
      if ((draft.imagePath ?? null) !== input.expectedImage)
        throw imageChanged();
      // Per hour only: pictures never count towards the weekly limit (Joel, 2026-10-30).
      const availableAt = await nextUploadAt(person, uploader.isAdmin, 'image');
      if (availableAt) throw limitReached(availableAt);
      return imageGrant(path, { id, uploader, input, version: ifMatch });
    };
    let outcome: Outcome;
    try {
      outcome = await runIdempotent(
        this.service,
        scope,
        idempotency.requestHash,
        prepare,
        { deadline: idempotency.deadline },
      );
    } catch (err) {
      // Nothing was made at Bunny, so there's nothing to discard either way.
      if (definite(err)) throw await this.refusal(err, person, 'image');
      outcome = await this.reconcile(
        scope,
        idempotency.requestHash,
        undefined,
        err,
      );
    }
    const granted = recordKey(outcome.response.id);
    const version = outcome.response.version ?? ifMatch + 1;
    if (outcome.replayed && granted !== path) {
      await this.checkReplayedImage(person, user, id, input, granted);
    }
    return {
      id,
      version,
      provider: 'bunny_s3',
      method: 'PUT',
      path: granted,
      ...images.sign(
        granted,
        input.fileSizeBytes,
        await this.store.linkEnds(granted),
      ),
    };
  }

  /**
   * Another attempt with this key had committed first, with picture `granted`. Its row is
   * renewed before the PUT is signed again, as a video's resume is, so the moderators' wait
   * (storyFile.reviewableFrom, set by the database) runs from this new link, not the first one.
   */
  private async checkReplayedImage(
    person: SurrealQueryable,
    user: RecordId,
    id: string,
    input: UploadRequest,
    granted: string,
  ) {
    const draft = await this.store.draft(person, id);
    if (!EDITABLE.includes(draft.status)) throw storyLocked();
    if (draft.imagePath !== granted) throw pictureGone();
    await this.requireAgreements(user);
    // A replay skips prepare's checks, so the picture meets the largest picture file in force
    // now before its PUT is signed again (Codex #253): refused as a fresh request would be.
    checkImage(input, await this.store.imageMaxBytes(person));
    let renewed: unknown;
    try {
      renewed = await this.store.renew(user, id, granted);
    } catch (err) {
      // The database checks the same again; a refusal here lost a race with another change.
      throw renewRefusal(err, pictureGone);
    }
    if (!renewed) throw pictureGone();
  }

  /**
   * Whether the draft's picture's file has arrived (GetStory, for its owner; Codex #140 round 3):
   * what the page counts as finished, never its own memory. null with image uploads off. An
   * unclear answer counts as not arrived: the page offers to add it again. Asks the zone only
   * until the picture is known to have arrived.
   */
  async imageArrived(path: string): Promise<boolean | null> {
    if (!this.images) return null;
    if (this.arrived.has(path)) return true;
    try {
      const there = await this.images.exists(path);
      if (there) this.remember(path);
      return there;
    } catch (err) {
      // Counted as not arrived.
      currentEvent()?.set({
        upload: { image_path: path, image_check_failed: errorName(err) },
      });
      return false;
    }
  }

  /** SubmitStory's checks on the story's files (submit-file-checks.ts). */
  checkBeforeSubmit(
    person: SurrealQueryable,
    id: string,
    until: number,
  ): Promise<void> {
    return this.submitChecks.check(person, id, until);
  }

  private remember(path: string) {
    if (this.arrived.size >= ARRIVED_REMEMBERED) {
      this.arrived.delete(this.arrived.values().next().value as string);
    }
    this.arrived.add(path);
  }

  /**
   * After a write with no answer: the key's stored response if it committed (its row and the
   * video on the draft went with it), else `503`, keeping the video. Trying again with the same
   * key then replays it, or makes the upload, without counting a second one.
   */
  private async reconcile(
    scope: IdempotencyScope,
    hash: string,
    videoId: string | undefined,
    cause: unknown,
  ): Promise<Outcome> {
    try {
      return await runIdempotent(this.service, scope, hash, async () => {
        throw new OutcomeUnknown();
      });
    } catch (err) {
      // The video is kept: an orphan until the sweep if the row never committed.
      currentEvent()?.set({
        upload: { video_id: videoId },
        error: { type: 'UploadOutcomeUnknown', code: errorName(cause) },
      });
      if (err instanceof IdempotencyKeyReusedError) throw err;
      throw new ServiceUnavailableException({
        code: 'upload_outcome_unknown',
        message:
          'We couldn’t confirm your upload started. Your story is saved; please try again.',
      });
    }
  }

  /**
   * A link for `videoId` again only while the story is editable, that video is still its file,
   * and nothing has arrived for it: a finished file can't be uploaded over (`409`).
   */
  private async checkResumable(
    person: SurrealQueryable,
    id: string,
    videoId: string | undefined,
  ): Promise<void> {
    const draft = await this.store.draft(person, id);
    if (!EDITABLE.includes(draft.status)) throw storyLocked();
    const video =
      videoId && draft.videoId === videoId
        ? await this.stream().video(videoId)
        : null;
    if (!video || !NOT_UPLOADED.includes(video.status)) throw nothingToResume();
  }

  /**
   * Before a link for an existing file is signed again: its row's renewal counts as touching
   * the draft, so if housekeeping deleted the draft as abandoned meanwhile, no link is signed.
   */
  private async renew(user: RecordId, id: string, videoId: string) {
    let renewed: unknown;
    try {
      renewed = await this.store.renew(user, id, videoId);
    } catch (err) {
      throw renewRefusal(err);
    }
    if (!renewed) throw nothingToResume();
  }

  /**
   * Before a picture's PUT is signed again (a replay): the database's own check that the person
   * has the latest terms of use, testimony consent and sharing principles, as its upload had (403).
   */
  private async requireAgreements(user: RecordId) {
    try {
      await this.store.requireTestimony(user);
    } catch (err) {
      throw agreementRefusalOf(err) ?? err;
    }
  }

  private async discard(videoId: string, what: string) {
    await this.stream()
      .deleteVideo(videoId)
      .catch((e: unknown) =>
        // An orphan until the sweep.
        note(
          {
            upload: {
              orphaned_video_id: videoId,
              orphaned: what,
              delete_failed: errorName(e),
            },
          },
          {
            severity: 'WARNING',
            message: 'Couldn’t delete a video (an orphan until the sweep)',
          },
        ),
      );
  }

  /** The draft at `ifMatch`, still editable and of the request's format. */
  private async checkDraft(
    person: SurrealQueryable,
    id: string,
    ifMatch: number,
    input: UploadRequest,
  ): Promise<DraftMedia> {
    const draft = await this.store.draft(person, id);
    if (draft.version !== ifMatch) throw new StaleVersionException();
    if (!EDITABLE.includes(draft.status)) throw storyLocked();
    if (input.format === 'image') {
      checkImage(input, await this.store.imageMaxBytes(person));
      return draft;
    }
    if (draft.primaryFormat !== input.format) {
      invalid([
        {
          pointer: '/format',
          message: `this is a ${draft.primaryFormat} story`,
        },
      ]);
    }
    checkMediaFile(input, await this.store.limits(person));
    return draft;
  }

  /**
   * The TUS link for the video, valid until the database says (fn::upload::link_ends: the file's
   * reviewableFrom, from the link given out last), read after the row was made or renewed.
   */
  private async target(
    bunny: BunnyStream,
    id: string,
    version: number,
    videoId: string,
  ): Promise<UploadTarget> {
    return {
      id,
      version,
      provider: 'bunny_tus',
      method: 'POST',
      ...bunny.sign(videoId, await this.store.linkEnds(videoId)),
    };
  }

  /**
   * The database's refusals of a grant (the API's checks can lose a race) as problems. A limit it
   * refused applies whoever the person is, so its time is always given.
   */
  private refusal(
    err: unknown,
    person: SurrealQueryable,
    format: UploadRequest['format'],
  ): Promise<unknown> {
    return grantRefusal(err, () => nextUploadAt(person, false, format));
  }
}

function scopeOf(user: RecordId, idempotency: Idempotency): IdempotencyScope {
  return { service: 'api-user', owner: user, key: idempotency.key };
}

/** Thrown by the reconciling lookup's command: it never writes. */
class OutcomeUnknown extends Error {}
