import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DatabaseQueryError,
  IdempotencyKeyReusedError,
  uploadLimitOf,
  WriteNotAppliedError,
} from '@heisreal/database';
import { agreementRefusalOf } from '../account/agreements';
import { StaleVersionException, storyLocked } from './story-problems';

/**
 * The problems (status and body) RequestUpload and SubmitStory's file checks answer, and how
 * the database's refusals of an upload become them.
 */

/** Video and audio uploads are off (no Bunny Stream library configured). */
export function uploadsUnavailable() {
  return new ServiceUnavailableException({
    code: 'uploads_unavailable',
    message: 'Uploading isn’t available right now. Your story is saved.',
  });
}

/** Bunny gave no size for the story's file: nothing is sent unchecked. */
export function sizeUnavailable(format: string) {
  return new ServiceUnavailableException({
    code: 'uploads_unavailable',
    message: `We couldn’t check your ${format} just now. Your story is saved; please try again.`,
  });
}

/** Picture uploads are off (no images zone configured). */
export function picturesUnavailable() {
  return new ServiceUnavailableException({
    code: 'uploads_unavailable',
    message: 'Adding a picture isn’t available right now. Your story is saved.',
  });
}

export function nothingToResume() {
  return new ConflictException({
    code: 'nothing_to_resume',
    message:
      'There’s no unfinished upload on this story to carry on with. Choose the file again to upload it.',
  });
}

/** Another picture is on the story than the one the person's page showed (Codex #140 round 3). */
export function imageChanged() {
  return new ConflictException({
    code: 'image_changed',
    message:
      'Your story’s picture was changed in another tab or window. Look at the picture it has now, then choose whether to replace it.',
  });
}

export function limitReached(availableAt: string) {
  return new HttpException(
    {
      code: 'upload_limit_reached',
      message:
        'You’ve started as many uploads as you can for now. Your story is saved, so you can upload later.',
      availableAt,
    },
    HttpStatus.CONFLICT,
  );
}

/**
 * The database answered, so the grant's write definitely didn't commit: a refusal (a THROW, a
 * conflict, a key used for another request), or a check before it. Anything else (no answer)
 * leaves it unknown.
 */
export function definite(err: unknown): boolean {
  return (
    err instanceof HttpException ||
    err instanceof DatabaseQueryError ||
    err instanceof WriteNotAppliedError ||
    err instanceof IdempotencyKeyReusedError
  );
}

export const errorName = (err: unknown) =>
  err instanceof Error ? err.name : 'error';

const messageOf = (err: unknown) =>
  err instanceof DatabaseQueryError ? err.message : String(err);

/**
 * A renewal's refusal (fn::upload::renew) as a problem. `gone`: the problem for a file no
 * longer on the story (a picture's replay says so in its own words).
 */
export function renewRefusal(
  err: unknown,
  gone: () => unknown = nothingToResume,
): unknown {
  const message = messageOf(err);
  if (/story_cmd:locked/.test(message)) return storyLocked();
  if (/nothing_to_resume/.test(message)) return gone();
  // Plan 4e: a new link needs what a story write needs agreed, as a new upload does.
  return agreementRefusalOf(err) ?? err;
}

/**
 * The database's refusals of a grant (the API's checks can lose a race) as problems.
 * `nextAllowedAt`: when the person may next upload, for a limit's `availableAt`.
 */
export async function grantRefusal(
  err: unknown,
  nextAllowedAt: () => Promise<string | undefined>,
): Promise<unknown> {
  if (err instanceof HttpException) return err;
  // Plan 4e: an upload needs the latest terms of use, testimony consent and sharing principles (403).
  const refusal = agreementRefusalOf(err);
  if (refusal) return refusal;
  const limit = uploadLimitOf(err);
  if (limit === 'hourly' || limit === 'weekly') {
    const at = await nextAllowedAt().catch(() => undefined);
    return limitReached(at ?? new Date(Date.now() + 3600_000).toISOString());
  }
  if (limit) {
    return new BadRequestException({
      code: 'validation_failed',
      message: 'The file is over the limits',
      errors: [
        limit === 'size'
          ? { pointer: '/fileSizeBytes', message: 'bigger than allowed' }
          : { pointer: '/durationSeconds', message: 'longer than allowed' },
      ],
    });
  }
  const message = messageOf(err);
  if (/story_cmd:stale_version/.test(message))
    return new StaleVersionException();
  if (/story_cmd:locked/.test(message)) return storyLocked();
  if (/image_changed:/.test(message)) return imageChanged();
  // The database's own checks of an image (its folder, type, size, shape).
  if (/upload_refused: an image/.test(message)) {
    return new BadRequestException({
      code: 'validation_failed',
      message: 'The upload isn’t valid',
      errors: [{ pointer: '', message: 'an image we can take' }],
    });
  }
  return err;
}
