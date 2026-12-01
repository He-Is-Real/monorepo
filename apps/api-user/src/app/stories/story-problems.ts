import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import {
  DatabaseQueryError,
  isStoryTextTooShortError,
  storyLimitOf,
  type SubmissionSettings,
  submissionLimitOf,
} from '@heisreal/database';
import { themesChanged } from './story-input';
import { agreementRefusalOf } from '../account/agreements';

/**
 * The problems (status and body) the person's story commands answer, and how the database's
 * refusals of a command become them: the API's checks can lose a race, so the database's own
 * checks in the command's transaction are read back from its error.
 */

/** 412: `If-Match` isn't the story's version. */
export class StaleVersionException extends HttpException {
  constructor() {
    super(
      {
        code: 'stale_version',
        message:
          'The story changed since you read it: read it again and re-apply your change',
      },
      HttpStatus.PRECONDITION_FAILED,
    );
  }
}

/** 428: `If-Match` is missing (our client's bug, never the person's). */
export class IfMatchRequiredException extends HttpException {
  constructor() {
    super(
      {
        code: 'if_match_required',
        message: 'This command needs If-Match with the story’s version',
      },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
}

/** Codes the commands THROW inside their transaction, read back from the error. */
const ERR =
  /\bstory_cmd:(not_found|stale_version|locked|not_written|not_editable)\b/;

const commandCode = (err: unknown) =>
  err instanceof DatabaseQueryError ? ERR.exec(err.message)?.[1] : undefined;

/** A story's text or files change only while it's being edited. */
export function storyLocked() {
  return new ConflictException({
    code: 'story_locked',
    message: 'A story can’t be changed once it’s submitted',
  });
}

export function notSubmittable() {
  return new ConflictException({
    code: 'story_not_submittable',
    message: 'Only a story being edited can be sent',
  });
}

/** Over the text maximum in force at submit: a clear 400 that says the limit (Joel, 2026-10-30). */
export function tooLong(max: number) {
  return new BadRequestException({
    code: 'story_text_too_long',
    message: `Your story is longer than the current limit of ${max} characters. Shorten it, then submit.`,
    limit: max,
    errors: [{ pointer: '/body', message: `at most ${max} characters` }],
  });
}

/** Outside themesMin–themesMax at submit (themes plan v3): "Choose 1–3 themes". */
export function themeCount({
  themesMin: min,
  themesMax: max,
}: SubmissionSettings) {
  const message =
    min === max
      ? `Choose ${max} ${max === 1 ? 'theme' : 'themes'}`
      : min === 0
        ? `Choose up to ${max} ${max === 1 ? 'theme' : 'themes'}`
        : `Choose ${min}–${max} themes`;
  return new BadRequestException({
    code: 'theme_count',
    message,
    errors: [{ pointer: '/themeIds', message: `from ${min} to ${max} themes` }],
  });
}

export function tooShort(min: number) {
  return new BadRequestException({
    code: 'story_text_too_short',
    message: `A written story needs at least ${min} characters to be submitted`,
    errors: [{ pointer: '/body', message: `at least ${min} characters` }],
  });
}

export function weeklyLimitReached(availableAt: string) {
  return new ConflictException({
    code: 'weekly_submission_limit_reached',
    message:
      'You’ve submitted as many stories for review as you can for now. Your draft is saved, so you can submit it later.',
    availableAt,
  });
}

/** CreateDraftStory's and EditStory's refusals as problems. */
export function commandProblem(err: unknown): unknown {
  if (err instanceof HttpException) return err;
  // Plan 4e: the person hasn't agreed to the latest terms of use or testimony consent.
  const refusal = agreementRefusalOf(err);
  if (refusal) return refusal;
  const over = storyLimitOf(err);
  if (over) {
    // The settings changed between the API's check and the write.
    return new BadRequestException({
      code: 'validation_failed',
      message: 'The story is over the limits',
      errors: [{ pointer: '/body', message: 'longer than allowed' }],
    });
  }
  if (submissionLimitOf(err) === 'open_drafts') {
    return new ConflictException({
      code: 'draft_limit_reached',
      message:
        'You already have as many drafts open as you can. Continue one of them, or submit one first.',
    });
  }
  const code = commandCode(err);
  if (code === 'not_found') return new NotFoundException();
  if (code === 'stale_version') return new StaleVersionException();
  if (code === 'locked' || /content is locked/.test(String(err)))
    return storyLocked();
  return err;
}

/** Edit's and DeleteStory's refusals as problems. */
export function lifecycleProblem(err: unknown): unknown {
  if (err instanceof HttpException) return err;
  const code = commandCode(err);
  if (code === 'not_found') return new NotFoundException();
  if (code === 'stale_version') return new StaleVersionException();
  if (code === 'not_editable') {
    return new ConflictException({
      code: 'story_not_editable',
      message:
        'Only a story waiting for review, published or not on the site right now can be taken down to edit',
    });
  }
  return err;
}

/** What a submit's problem may read again: the limits in force now. */
export interface SubmitLimitsNow {
  settings(): Promise<SubmissionSettings>;
  nextSubmissionAt(): Promise<string | undefined>;
}

/** SubmitStory's refusals as problems. */
export async function submitProblem(
  err: unknown,
  now: SubmitLimitsNow,
): Promise<unknown> {
  if (err instanceof HttpException) return err;
  // Plan 4e: not agreed to the latest terms or testimony consent (403), or the sharing box's
  // version isn't the latest any more (409); refused in the transaction, nothing committed.
  const refusal = agreementRefusalOf(err);
  if (refusal) return refusal;
  const overLimit = await submitLimitProblem(err, now);
  if (overLimit) return overLimit;
  const code = commandCode(err);
  if (code === 'not_found') return new NotFoundException();
  if (code === 'stale_version') return new StaleVersionException();
  if (/status_step: a person can.t sent a story/.test(String(err))) {
    return notSubmittable();
  }
  return err;
}

/** A limit the database refused the submit for, said with the limit in force now. */
async function submitLimitProblem(
  err: unknown,
  now: SubmitLimitsNow,
): Promise<HttpException | undefined> {
  if (submissionLimitOf(err) === 'weekly_submission') {
    const at = await now.nextSubmissionAt().catch(() => undefined);
    return weeklyLimitReached(
      at ?? new Date(Date.now() + 7 * 864e5).toISOString(),
    );
  }
  if (isStoryTextTooShortError(err)) {
    const set = await now.settings().catch(() => undefined);
    return tooShort(set?.storyTextMin ?? 0);
  }
  const over = storyLimitOf(err);
  if (over === 'themes_changed') return themesChanged();
  if (over) {
    // The settings changed (or a theme was deleted) between the API's check and the submit.
    const set = await now.settings();
    return over === 'text' ? tooLong(set.storyTextMax) : themeCount(set);
  }
  return undefined;
}
