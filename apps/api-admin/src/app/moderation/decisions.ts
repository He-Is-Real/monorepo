import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { isMediaNotReadyError, trimmedTextLength } from '@heisreal/database';
import { ProblemException } from '@heisreal/http';

/**
 * The moderators' decisions (M3 plan PR 6; Joel, 2026-11-11: M3 basics; the first
 * decision wins). Each adds one entry to the story's status log, whose own rules (storyStatusLog_step)
 * check the step against the story's state, the note, the media wait and the testimony consent,
 * and move the story. Moderators decide straight from `pending` (no pick-up).
 */
export type Decision =
  | 'approved'
  | 'changesRequested'
  | 'rejected'
  | 'hiddenByModerator'
  | 'shownByModerator'
  | 'returnedToQueue';

/** Longest note a moderator may leave (Joel's plan: 1–2000 characters). */
export const NOTE_MAX = 2000;

/**
 * Joel, 2026-11-11: a decision is about what the moderator looked at, so it names the
 * story's current status entry and the files the review page showed, never the edit number
 * (background work changes the version without changing what was reviewed, and a picture video
 * replaces the file without it). Sent back in `If-Match` as an opaque tag.
 * `media` and `image` are the files' ids, which a file replaced at the video host keeps, so the tag
 * also carries the fingerprints of what the page showed (SB43; story-media.ts). Not signed: opening
 * the story gives any moderator a current tag, so making one up gains them nothing.
 */
export interface Reviewed extends Fingerprints {
  entry: string;
  media: string | null;
  image: string | null;
}

/** The SHA-256 of each file the review page showed; null: it has none, or couldn't be read. */
export interface Fingerprints {
  mediaHash: string | null;
  imageHash: string | null;
}

export function reviewTag(r: Reviewed): string {
  return Buffer.from(
    JSON.stringify([r.entry, r.media, r.image, r.mediaHash, r.imageHash]),
  ).toString('base64url');
}

/**
 * `If-Match: "<reviewTag>"`; `undefined` when missing, `'invalid'` when it isn't one of ours. A
 * draft never sent has no status entry (`entry` empty), so no decision can name one.
 */
export function parseReviewTag(
  header: string | undefined,
): Reviewed | undefined | 'invalid' {
  if (header === undefined || header.trim() === '') return undefined;
  const m = /^"([A-Za-z0-9_-]{1,2048})"$/.exec(header.trim());
  if (!m) return 'invalid';
  try {
    const parts = JSON.parse(
      Buffer.from(m[1], 'base64url').toString('utf8'),
    ) as unknown;
    if (
      Array.isArray(parts) &&
      parts.length === 5 &&
      typeof parts[0] === 'string' &&
      parts[0] !== '' &&
      parts.slice(1).every((p) => p === null || typeof p === 'string')
    ) {
      return {
        entry: parts[0],
        media: parts[1] as string | null,
        image: parts[2] as string | null,
        mediaHash: parts[3] as string | null,
        imageHash: parts[4] as string | null,
      };
    }
  } catch {
    // fall through
  }
  return 'invalid';
}

/** The story, or a file it shows, isn't what the moderator reviewed. */
export const storyChanged = () =>
  new ProblemException(
    HttpStatus.PRECONDITION_FAILED,
    'stale_version',
    'Precondition failed',
    'This story changed since you opened it',
  );

const invalid = (pointer: string, message: string) =>
  new BadRequestException({
    code: 'validation_failed',
    message,
    errors: [{ pointer, message }],
  });

/** A moderator's note to the person or reason for hiding: 1–2000 characters, spaces trimmed. */
export function parseNote(body: unknown, field: string): string {
  const value =
    body && typeof body === 'object'
      ? (body as Record<string, unknown>)[field]
      : undefined;
  if (typeof value !== 'string' || trimmedTextLength(value) === 0) {
    throw invalid(`/${field}`, 'Write a note to go with this decision');
  }
  const note = value.trim();
  if ([...note].length > NOTE_MAX) {
    throw invalid(`/${field}`, `Keep the note to ${NOTE_MAX} characters`);
  }
  return note;
}

/**
 * Approve and Show again: `approveAnyway` (Admin only) skips the waits: the upload cooldown (MA4 D),
 * processing and the transcript.
 */
export function parseAnyway(body: unknown): boolean {
  if (body === undefined || body === null) return false;
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('', 'The body is an object');
  }
  const value = (body as Record<string, unknown>)['approveAnyway'];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw invalid('/approveAnyway', 'approveAnyway is true or false');
  }
  return value;
}

/**
 * The time in a `media_recently_uploaded` refusal ("… it can be approved after <time>"), a UTC
 * timestamp the database puts in the text (fn::story::approval_wait; its wording is pinned by
 * libs/database's approval-wait.int-spec.ts). Not one: no time is given.
 */
function availableAtOf(message: string): string | undefined {
  const at = /can be approved after (\S+)/.exec(message)?.[1];
  return at && !Number.isNaN(Date.parse(at))
    ? new Date(at).toISOString()
    : undefined;
}

/** The refusals a story in the `processing` list can wait on (HELD_LET, moderation.store.ts). */
const WAITS = [
  { code: 'media_recently_uploaded' },
  { code: 'media_not_ready' },
  { code: 'media_still_processing' },
  { code: 'transcript_not_ready' },
] as const;

/**
 * Why a waiting story can't be approved yet, from the database's refusal (`<code>: <words>`): the
 * same code and time its approval would answer (decisionProblem).
 */
export function waitOf(message: string) {
  const wait = WAITS.find((w) => message.startsWith(`${w.code}:`));
  if (!wait) throw new Error(`Not a wait the list knows: ${message}`);
  return { ...wait, availableAt: availableAtOf(message) ?? null };
}

/**
 * The database's refusals as problems (409 unless said), each with a stable code the web turns
 * into plain words. Anything else is thrown as it is.
 */
export function decisionProblem(err: unknown): unknown {
  if (err instanceof HttpException) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('moderation_cmd:not_found')) {
    return new NotFoundException();
  }
  // Only the database's own word for another moderator's decision. A clash still there after
  // its retries (retryOnConflict) is not one: it is the normal error.
  if (message.includes('moderation_cmd:decided')) {
    return new ConflictException({
      code: 'already_decided',
      message: 'Another moderator has already decided this story',
    });
  }
  if (message.includes('moderation_cmd:changed')) {
    return storyChanged();
  }
  if (/\bmedia_recently_uploaded:/.test(message)) {
    return new ConflictException({
      code: 'media_recently_uploaded',
      message: 'The story’s files were uploaded recently',
      availableAt: availableAtOf(message),
    });
  }
  if (/\bmedia_still_processing:/.test(message)) {
    return new ConflictException({
      code: 'media_still_processing',
      message: 'The story’s files are still being processed',
    });
  }
  if (/\btranscript_not_ready:/.test(message)) {
    return new ConflictException({
      code: 'transcript_not_ready',
      message: 'The story’s transcript is still being made',
    });
  }
  if (/\btranscript_unavailable:/.test(message)) {
    return new ConflictException({
      code: 'transcript_unavailable',
      message: 'The story’s transcript couldn’t be made',
    });
  }
  if (isMediaNotReadyError(err)) {
    return new ConflictException({
      code: 'media_not_ready',
      message: 'The story’s files haven’t finished processing',
    });
  }
  if (/\btestimony_consent_required:/.test(message)) {
    return new ConflictException({
      code: 'testimony_consent_required',
      message: 'The person hasn’t agreed to the testimony consent',
    });
  }
  if (/\bstatus_step:/.test(message)) {
    return new ConflictException({
      code: 'wrong_status',
      message: 'The story’s state doesn’t allow this',
    });
  }
  return err;
}

/** Only an Admin approves anyway. */
export function requireAdminForAnyway(anyway: boolean, role?: string): void {
  if (anyway && role !== 'Admin') {
    throw new ForbiddenException({
      code: 'role_required',
      message: 'Only an Admin can approve anyway',
      requiredRole: 'Admin',
    });
  }
}
