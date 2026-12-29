import { retryOnConflict, runQuery } from '@heisreal/database';
import { MAX_TRIES } from '@heisreal/logging';
import { writeRetryLimit } from '@heisreal/logging/event';
import type { SurrealQueryable } from 'surrealdb';
import { ServiceUnavailableException } from '@nestjs/common';
import { BunnyCallFailed, type WriterBunny } from './bunny';
import type { QueuedJob } from './media-queue';
import {
  PictureChanged,
  PictureNotShown,
  type ShownPicture,
  showPicture,
  shownAlready,
  untouched,
  type VideoPicture,
} from './video-picture';

/**
 * The media worker's answer to one check job (media-worker-final.html, sections 1 and 3;
 * libs/contracts/openapi/worker.yaml, `MediaAnswer`). The worker never trusts Bunny's notice: it
 * asks Bunny itself, with the read-only key, just before it calls the writer, and answers with
 * what it found.
 * - `ready`: encoded, with its real facts; `title` is the video's title at Bunny, which is the
 *   story's id, a second check that the video is that story's.
 * - `failed`: Bunny couldn't encode it.
 * - `encoding`: Bunny is still working on it (a notice that came early).
 * - `gone`: Bunny has no such video (deleted).
 */
export type MediaAnswer =
  | {
      outcome: 'ready';
      title: string;
      width: number;
      height: number;
      lengthSeconds: number;
      thumbnailFileName: string;
    }
  | { outcome: 'failed' }
  | { outcome: 'encoding' | 'gone' };

/**
 * How the job ended (mediaJob.outcome): the answer was saved (`applied`), a newer answer was
 * already in (`stale`), or its file is no longer one a story shows (`gone`).
 */
export type AnswerOutcome = 'applied' | 'stale' | 'gone';

/** What the writer tells the worker after a failure: try again later, or stop (the job gave up). */
export interface FailureReply {
  retry: boolean;
  /** The job's outcome once it has ended (gave_up, or how an earlier answer ended it). */
  outcome?: AnswerOutcome | 'gave_up';
}

export class InvalidMediaJobCall extends Error {
  override name = 'InvalidMediaJobCall';
}
/**
 * The call names another video than the job's (Joel, 2026-11-08, B): nothing is written, and the
 * worker counts it as a failure, so a mixed-up job gives up after 3 instead of looping.
 */
export class MediaJobWrongVideo extends Error {
  override name = 'MediaJobWrongVideo';
}
/** No such job: never made, or gone with its file (erasure, tidy-up). The worker drops it. */
export class MediaJobNotFound extends Error {
  override name = 'MediaJobNotFound';
}

/**
 * After this many failures a job gives up (the table replaces dead letters), and the nightly
 * clean-up's new check picks its file up (the retries rule, kind 2: it was 5; Joel,
 * 2026-11-27). The queue redelivers 10 s, then 20 s, apart, so a job gives up after about 30
 * seconds of trouble.
 */
export const MAX_FAILURES = MAX_TRIES;

/**
 * Why a job gave up (mediaJob.errorType; Part 1a, P1a-4 A: a fixed list). `file_unusable` is the
 * writer's own finding ({@link answerFailed}), never a worker's code.
 */
export type ErrorType =
  'file_unusable' | 'bunny_unavailable' | 'worker_error' | 'other';

/** The worker's (and the writer's own) codes for its own faults: a bug, a missing tool, a crash. */
const WORKER_CODES = new Set([
  'worker_error',
  'key_unavailable',
  'answer_rejected',
  'pass_rejected',
  'pass_malformed',
  'sound_rejected',
  'sound_malformed',
  'render_failed',
  'ffmpeg_missing',
  'too_large',
  'webp_pipe',
  'jpeg_pipe',
  'picture_unreachable',
  'picture_not_webp',
  'picture_too_big',
  'picture_unsafe',
  'source_gone',
  'source_not_ready',
  'source_unreachable',
  'source_missing',
  'upload_refused',
  'upload_unreachable',
  'recognition_failed',
  'transcript_invalid',
]);

/**
 * The errorType of a job that gave up on the failure `code`: Bunny's (`bunny_*`: it didn't
 * answer, refused or had an outage), the worker's own, or anything else. Never file_unusable:
 * the worker can't blame the file (Part 1a).
 */
export function errorTypeOf(code: string): Exclude<ErrorType, 'file_unusable'> {
  if (code.startsWith('bunny_')) return 'bunny_unavailable';
  if (WORKER_CODES.has(code)) return 'worker_error';
  return 'other';
}

/** mediaJob:<ulid> (fn::media::queue_job). */
export const JOB_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** A Bunny video id (a GUID): the job's file is storyFile:<video id>. */
const VIDEO_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A failure's short code (mediaJob.lastError), e.g. bunny_unreachable. */
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
/** One path segment at Bunny (fn::media::safe_segment), e.g. `thumbnail_1a2b3c4d.jpg`. */
const FILE_NAME = /^[A-Za-z0-9._-]{1,200}$/;
const OUTCOMES = ['ready', 'failed', 'encoding', 'gone'] as const;

const positiveInt = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max;

export function parseJobId(input: unknown): string {
  if (typeof input !== 'string' || !JOB_ID.test(input)) {
    throw new InvalidMediaJobCall('not a media job id');
  }
  return input;
}

/**
 * The Bunny video id every answer and failure carries (`videoId`; Joel, 2026-11-08, B): the
 * writer refuses a call whose video isn't the job's. Throws {@link InvalidMediaJobCall} if
 * malformed.
 */
export function parseVideoId(input: unknown): string {
  const video =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)['videoId']
      : undefined;
  if (typeof video !== 'string' || !VIDEO_ID.test(video)) {
    throw new InvalidMediaJobCall('a call needs the job’s video id');
  }
  return video;
}

/** The answer, checked field by field; throws {@link InvalidMediaJobCall} otherwise. */
export function parseMediaAnswer(input: unknown): MediaAnswer {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidMediaJobCall('not an object');
  }
  const m = input as Record<string, unknown>;
  const outcome = m['outcome'];
  if (!OUTCOMES.includes(outcome as (typeof OUTCOMES)[number])) {
    throw new InvalidMediaJobCall('unknown outcome');
  }
  if (outcome !== 'ready') {
    return outcome === 'failed'
      ? { outcome }
      : { outcome: outcome as 'encoding' | 'gone' };
  }
  return parseReadyAnswer(m);
}

/** A ready answer's facts, each checked; throws {@link InvalidMediaJobCall} otherwise. */
function parseReadyAnswer(m: Record<string, unknown>): MediaAnswer {
  const { title, width, height, lengthSeconds, thumbnailFileName } = m;
  if (typeof title !== 'string' || title.length === 0 || title.length > 200) {
    throw new InvalidMediaJobCall('a ready answer needs the video’s title');
  }
  if (!positiveInt(width, 16_384) || !positiveInt(height, 16_384)) {
    throw new InvalidMediaJobCall('a ready answer needs a width and height');
  }
  if (!positiveInt(lengthSeconds, 7 * 24 * 3600)) {
    throw new InvalidMediaJobCall('a ready answer needs a length over 0');
  }
  if (
    typeof thumbnailFileName !== 'string' ||
    !FILE_NAME.test(thumbnailFileName) ||
    thumbnailFileName === '.' ||
    thumbnailFileName === '..'
  ) {
    throw new InvalidMediaJobCall(
      'a ready answer needs its thumbnail’s file name',
    );
  }
  return {
    outcome: 'ready',
    title,
    width,
    height,
    lengthSeconds,
    thumbnailFileName,
  };
}

/** The failure's short code; throws {@link InvalidMediaJobCall} otherwise. */
export function parseFailure(input: unknown): string {
  const code =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)['code']
      : undefined;
  if (typeof code !== 'string' || !ERROR_CODE.test(code)) {
    throw new InvalidMediaJobCall('a failure needs a short code');
  }
  return code;
}

/**
 * The answer's whole write, as one transaction's body (no BEGIN/COMMIT, so a test can hold it
 * open): read the job and its file, decide, write the file's facts and end the job, together
 * (Joel, 2026-11-07: an older answer never undoes a newer one, the worker calling the writer directly, and the round 3 fix; nothing is computed from an earlier read).
 * - gone: the file isn't one its story shows now (replaced, removed, the story deleted), it isn't
 *   a video or audio file, or a `ready` answer's title isn't the story's id;
 * - stale: an answer that reached the writer at or after this one's `$at` is already in
 *   (storyFile.checkedAt);
 * - applied: every fact written, with checkedAt = `$at`, even when they were already so, so an
 *   older answer arriving later still loses. The file's events then hide or show the story
 *   again (fn::story::check_files) and step its version only if something it shows changed.
 * What a ready answer writes (the render decision, audio-picture-video.html):
 * - a person's video: its facts and, for a sent story, the picture Bunny shows for it
 *   (`$pictureOf`, `$picturePath`: {@link answerReady}). The database refuses it without one
 *   (picture_not_shown), and it is refused if the story's picture has changed since Bunny was asked
 *   (picture_changed);
 * - a person's own audio upload (no renderOf): its length and real size only, still `processing`: it
 *   is ready only once its picture video is (approval needs that), so a render job of it opens;
 * - a person's own upload's real size (RM1, Joel, 2026-12-29), which the writer asked Bunny for
 *   ({@link answerReady}): without one the write is refused (media_size_missing);
 * - a picture video (renderOf): its facts, its thumbnailPath and its recording's real size, never its
 *   own; if the story's picture is no longer the
 *   one it was made with (thumbnailOf), a render job of it opens (reason picture_changed).
 * Every answer ends the job if it is still open; a job already ended
 * keeps its outcome. A render doesn't open for a waiting or system-hidden story whose file has
 * used its nightly retries (Part 1a; Codex r6): the database's mediaJob_rules refuses every
 * new job then, so `render` comes back empty and "a problem on our side" stays.
 * Part 1a (Joel, 2026-11-10; P1a-4 A): what a not-ready answer writes (`$failure`, set by
 * {@link answerVars}):
 * - `unusable`: Bunny's "failed to process", which the writer confirmed ({@link answerFailed}):
 *   the file is `failed`, with no length, and the job gives up with errorType file_unusable,
 *   together. No
 *   automatic re-encode (Joel, 2026-11-17). The database then sends a story waiting for
 *   review, published or off the site back to its owner at once (fn::story::check_files);
 * - `gone`: Bunny has no such video (never the person's fault): the file is `processing` and the
 *   job gives up with errorType other, for the housekeeping to try again and the moderators to see.
 * A failure is recorded only on a job still open (else `stale`).
 * A ready answer whose file is too big or too long (RM1 and TL1, Joel, 2026-12-29): the database
 * itself makes it `failed` in the same write, and sends a waiting story back to its owner (a
 * rejected one stays rejected)
 * (fn::media::over_limit: this login can read neither the story's status nor the limit). The job is
 * still `applied`, as its answer was saved, and no render or transcribe job opens.
 * Answers the outcome, and the render or transcribe job opened, if any (the writer sends it after
 * the commit). With `$probe` it writes nothing and always throws ({@link needsPicture}).
 */
export const ANSWER_SQL = `
  LET $j = (SELECT kind, file, doneAt, reasons FROM ONLY type::record('mediaJob', $job));
  IF $j = NONE { THROW 'media_job_not_found' };
  IF <string> record::id($j.file) != $videoId { THROW 'media_job_wrong_video' };
  IF $j.kind != 'check' { THROW 'media_job_not_a_check' };
  LET $f = (SELECT id, format, story, checkedAt, detachedAt, renderOf, thumbnailOf, processing,
      lengthSeconds, realSizeBytes
    FROM ONLY $j.file);
  LET $shown = $f != NONE AND $f.format IN ['video', 'audio'] AND $f.detachedAt = NONE
    AND record::exists($f.story) AND $f.story.mediaFile = $f.id
    AND ($title = NONE OR $title = <string> record::id($f.story));
  LET $outcome = IF !$shown { 'gone' }
    ELSE IF $f.checkedAt != NONE AND $f.checkedAt >= <datetime> $at { 'stale' }
    -- Part 1a: a failure is recorded only on a job still open (a redelivery of an ended job
    -- leaves it to the job Bunny's own notice opens), so its end says why.
    ELSE IF $failure != NONE AND $j.doneAt != NONE { 'stale' }
    ELSE { 'applied' };
  LET $source = $f.format = 'audio' AND $f.renderOf = NONE;
  -- Read from the story itself: f.story.image.file (a link through an empty image) fails on
  -- 3.2.4 with "Specify a database to use".
  LET $picture = IF $shown { (SELECT VALUE image.file FROM ONLY $f.story) };
  IF $outcome = 'applied' AND $picturePath != NONE {
    LET $of = IF $pictureOf != NONE { type::record('storyFile', $pictureOf) };
    IF $picture != $of { THROW 'picture_changed' };
  };
  IF $outcome = 'applied' AND $ready AND $f.renderOf = NONE AND $video.realSizeBytes = NONE
    AND $noSizeField != true {
    THROW 'media_size_missing';
  };
  IF $outcome = 'applied' {
    -- An unreadable file keeps no length and no real size, unless it was already found over a limit:
    -- a failed file with either is one of those (fn::media::found_over_limit).
    LET $facts = IF $failure = 'unusable' {
        object::extend($notReady, {
          lengthSeconds: IF $f.processing = 'failed' { $f.lengthSeconds },
          realSizeBytes: IF $f.processing = 'failed' { $f.realSizeBytes }
        })
      }
      ELSE IF !$ready { $notReady }
      ELSE IF $source { { processing: 'processing', lengthSeconds: $video.lengthSeconds,
        realSizeBytes: $video.realSizeBytes } }
      ELSE IF $f.format = 'video' AND $probe = true {
        object::extend($video, { thumbnailPath: NONE })
      }
      ELSE IF $f.format = 'video' AND $picturePath != NONE {
        object::extend($video, { thumbnailOf: $picture, thumbnailPath: $picturePath })
      }
      ELSE IF $f.format = 'video' { $video }
      ELSE { object::extend($video, { thumbnailPath: <string> record::id($f.id) + '/' + $thumb,
        realSizeBytes: $f.realSizeBytes ?? (SELECT VALUE realSizeBytes FROM ONLY $f.renderOf) }) };
    LET $facts = IF $noSizeField = true { object::remove($facts, 'realSizeBytes') } ELSE { $facts };
    UPDATE $f.id MERGE object::extend($facts, { checkedAt: <datetime> $at }) RETURN NONE;
  };
  IF $probe = true { THROW 'picture_not_needed' };
  -- The database made the file failed in that write (it is over a limit): no job opens for it.
  LET $usable = $outcome = 'applied' AND $ready
    AND (SELECT VALUE processing FROM ONLY $f.id) != 'failed';
  LET $render = IF $usable AND $f.format = 'audio'
    AND ($source OR $f.thumbnailOf != $picture) {
    LET $reasons = IF $source { $j.reasons } ELSE { ['picture_changed'] };
    LET $queued = $reasons.map(|$r| fn::media::queue_job($f.id, 'render', $r));
    $queued[array::len($queued) - 1]
  };
  -- TC4: a ready file of a story sent for review gets a transcribe job (storyFile_transcribe, in
  -- the write above); the writer sends it after the commit. Only one not sent yet, so a resent
  -- job isn't sent twice.
  LET $transcribe = IF $usable {
    (SELECT <string> record::id(id) AS job, <string> record::id($f.story) AS story,
        <string> record::id(file) AS video
      FROM mediaJob WHERE file = $f.id AND kind = 'transcribe' AND doneAt = NONE
        AND sentAt = NONE)[0]
  };
  LET $end = IF $outcome = 'applied' AND $failure IN ['unusable', 'gone'] { 'gave_up' }
    ELSE { $outcome };
  IF $j.doneAt = NONE {
    UPDATE type::record('mediaJob', $job) SET doneAt = time::now(), outcome = $end,
      errorType = IF $end != 'gave_up' { NONE } ELSE IF $failure = 'unusable' { 'file_unusable' }
        ELSE { 'other' },
      lastError = IF $outcome = 'applied' AND $failure = 'gone' { 'bunny_video_gone' }
        ELSE { lastError } RETURN NONE;
  };
  { outcome: $end, render: $render, transcribe: $transcribe };`;

/** What a not-ready answer records (ANSWER_SQL's `$failure`). */
type Failure = 'unusable' | 'gone';

type ReadyAnswer = Extract<MediaAnswer, { outcome: 'ready' }>;

/**
 * An answer as the writer applies it: the worker's, with a `failed` one confirmed by the writer
 * ({@link answerFailed}), and a `ready` one with the real size of the person's own upload, which the
 * writer asked Bunny for ({@link answerReady}).
 */
export type WriterAnswer =
  | Exclude<MediaAnswer, { outcome: 'ready' }>
  | (ReadyAnswer & { realSizeBytes?: number });

/**
 * The query's variables: whether the answer is ready, the facts for a file that isn't
 * (`notReady`) and for a ready one (`video`; an audio upload keeps only its length and real size), its
 * thumbnail's file name, which the write puts under a picture video's own folder at Bunny (its
 * file's id), and the picture Bunny shows for a sent story's video (`shown`).
 */
export function answerVars(
  job: string,
  video: string,
  answer: WriterAnswer,
  arrivedAt: string,
  shown?: ShownPicture,
): Record<string, unknown> {
  const vars = {
    job,
    videoId: video,
    at: arrivedAt,
    failure: undefined as Failure | undefined,
  };
  if (answer.outcome !== 'ready') {
    // Part 1a: Bunny's failure, confirmed by the writer, makes the file failed. A video
    // Bunny no longer has leaves it processing.
    const failure: Failure | undefined =
      answer.outcome === 'gone'
        ? 'gone'
        : answer.outcome === 'failed'
          ? 'unusable'
          : undefined;
    const processing = failure === 'unusable' ? 'failed' : 'processing';
    return { ...vars, failure, ready: false, notReady: { processing } };
  }
  return {
    ...vars,
    ready: true,
    title: answer.title,
    thumb: answer.thumbnailFileName,
    pictureOf: shown?.picture ?? undefined,
    picturePath: shown?.path,
    video: {
      processing: 'ready',
      width: answer.width,
      height: answer.height,
      lengthSeconds: answer.lengthSeconds,
      realSizeBytes: answer.realSizeBytes,
    },
  };
}

/**
 * What an answer did: its outcome, and the render or transcribe job it opened (to send after the
 * commit).
 */
export interface AnswerResult {
  outcome: AnswerOutcome | 'gave_up';
  render: QueuedJob | null;
  transcribe: QueuedJob | null;
}

/**
 * Runs {@link ANSWER_SQL} in a transaction. A release starts this server a few minutes before it
 * updates the database, which refuses the whole write while it has no `realSizeBytes`: the answer is
 * then written without the size, so no job is lost.
 */
async function runAnswer(
  db: SurrealQueryable,
  vars: Record<string, unknown>,
): Promise<unknown[]> {
  const sql = `BEGIN TRANSACTION;${ANSWER_SQL}\nCOMMIT TRANSACTION;`;
  try {
    return await runQuery(db, sql, vars);
  } catch (err) {
    if (!(err instanceof Error) || !NO_SIZE_FIELD.test(err.message)) throw err;
    return runQuery(db, sql, { ...vars, noSizeField: true });
  }
}
const NO_SIZE_FIELD = /realSizeBytes.*no such field exists/;

/**
 * Applies the worker's answer about `video` to the job's file (refused with
 * {@link MediaJobWrongVideo} if that isn't the job's video), signed in as service:workflow (the
 * only login that may set a file's processing), and ends the job, in one transaction.
 * `arrivedAt` is when the worker's call reached the writer: an answer applies only if no
 * answer that arrived at or after it is in. A transaction conflict (another answer, a moderator's
 * step or an erasure on the same person) re-runs it from scratch. `shown`: the picture Bunny shows
 * for a sent story's video. Without it, or with one the story no longer has, a ready answer for such
 * a video throws {@link PictureNotShown} or {@link PictureChanged}, with nothing written.
 */
export async function answerJob(
  db: SurrealQueryable,
  job: string,
  video: string,
  answer: WriterAnswer,
  arrivedAt: string,
  shown?: ShownPicture,
): Promise<AnswerResult> {
  const vars = answerVars(job, video, answer, arrivedAt, shown);
  return retryOnConflict(
    async () => {
      const results = await runAnswer(db, vars).catch(refusal);
      const r = results[results.length - 2] as {
        outcome: AnswerOutcome | 'gave_up';
        render?: Omit<QueuedJob, 'kind'> | null;
        transcribe?: Omit<QueuedJob, 'kind'> | null;
      };
      return {
        outcome: r.outcome,
        render: r.render ? { ...r.render, kind: 'render' } : null,
        transcribe: r.transcribe
          ? { ...r.transcribe, kind: 'transcribe' }
          : null,
      };
    },
    { record: `mediaJob:${job}` },
  );
}

/**
 * Whether this ready answer needs the story's picture put at Bunny first: the job's file is the
 * video of a story that has been sent (any state but `editing`), and isn't too big or too long. The writer's
 * login can't read a waiting story's status, so it asks the database by trying the write with no
 * thumbnail recorded (ANSWER_SQL with `$probe`), which is always undone.
 */
async function needsPicture(
  db: SurrealQueryable,
  vars: Record<string, unknown>,
): Promise<boolean> {
  try {
    await retryOnConflict(
      () => runAnswer(db, { ...vars, probe: true }).catch(refusal),
      { record: `mediaJob:${vars['job']}` },
    );
  } catch (err) {
    if (err instanceof PictureNotShown) return true;
    if (err instanceof Error && err.message.includes('picture_not_needed')) {
      return false;
    }
    throw err;
  }
  throw new Error('the picture probe was not undone');
}

/** The file's own record of the picture Bunny shows for it, and its story's picture now. */
const VIDEO_PICTURE_SQL = `
  LET $f = (SELECT format, story, thumbnailOf, thumbnailPath
    FROM ONLY type::record('storyFile', $video));
  LET $picture = IF $f != NONE { (SELECT VALUE image.file FROM ONLY $f.story) };
  { video: $f.format = 'video',
    wanted: IF $picture != NONE { <string> record::id($picture) },
    recordedOf: IF $f.thumbnailOf != NONE { <string> record::id($f.thumbnailOf) },
    recordedPath: $f.thumbnailPath };`;

/**
 * Applies a ready answer. First, the real size of a person's own upload (RM1, Joel, 2026-12-29): the
 * writer asks Bunny, and without an answer nothing is written: that is the job's failure
 * ({@link failJob}), so the queue brings the job back, and after the third the nightly clean-up opens
 * a new check of a waiting story's file. A picture video's size is never asked: it is judged by its
 * recording's. Then the picture (TL2, Joel, 2026-12-29). For a sent story's own video, Bunny first shows
 * the story's picture, or its own frame if there is none (video-picture.ts), and the answer's write
 * records it. Bunny is called outside the transaction, so the write checks again that the story
 * still has that video and that picture: if not, nothing is recorded and the worker tries the job
 * again later (`retry`, counting nothing). A Bunny call that fails is the job's failure
 * ({@link failJob}), unless the story no longer wants that picture: then it counts nothing either.
 */
export async function answerReady(
  db: SurrealQueryable,
  bunny: Pick<
    WriterBunny,
    'originalBytes' | 'thumbnailName' | 'setPicture'
  > | null,
  job: string,
  video: string,
  answer: ReadyAnswer,
  arrivedAt: string,
): Promise<AnswerResult | FailureReply> {
  try {
    const sized = await withRealSize(db, bunny, job, video, answer);
    if ('retry' in sized) return sized;
    const shown = await pictureFor(db, bunny, job, video, sized, arrivedAt);
    if (shown && 'retry' in shown) return shown;
    return await answerJob(db, job, video, sized, arrivedAt, shown);
  } catch (err) {
    if (err instanceof PictureChanged || err instanceof PictureNotShown) {
      return { retry: true };
    }
    throw err;
  }
}

/**
 * The answer with the file's real size, when the job's file is the person's own upload and its story
 * still shows it; any other answer as it is. The job's failure when Bunny gives no size; 503 with
 * Bunny off.
 */
async function withRealSize(
  db: SurrealQueryable,
  bunny: Pick<WriterBunny, 'originalBytes'> | null,
  job: string,
  video: string,
  answer: ReadyAnswer,
): Promise<(ReadyAnswer & { realSizeBytes?: number }) | FailureReply> {
  const { ownUpload } = await beforeBunny(db, job, video, answer.title);
  if (!ownUpload) return answer;
  if (!bunny) throw new ServiceUnavailableException('Bunny is off');
  try {
    return { ...answer, realSizeBytes: await bunny.originalBytes(video) };
  } catch (err) {
    if (!(err instanceof BunnyCallFailed)) throw err;
    return failJob(db, job, video, err.code);
  }
}

/**
 * The picture to record with the answer, once Bunny shows it; undefined when none has to be. When
 * Bunny's call fails, the job's failure, counted only while the story still wants that picture.
 */
async function pictureFor(
  db: SurrealQueryable,
  bunny: Pick<WriterBunny, 'thumbnailName' | 'setPicture'> | null,
  job: string,
  video: string,
  answer: Extract<WriterAnswer, { outcome: 'ready' }>,
  arrivedAt: string,
): Promise<ShownPicture | FailureReply | undefined> {
  const needed = () =>
    needsPicture(db, answerVars(job, video, answer, arrivedAt));
  const now = (await runQuery(db, VIDEO_PICTURE_SQL, { video })).at(
    -1,
  ) as VideoPicture & { video: boolean };
  if (!now.video || shownAlready(now, video, answer.thumbnailFileName)) {
    return undefined;
  }
  if (!(await needed())) return undefined;
  const recorded = untouched(now, video, answer.thumbnailFileName);
  if (recorded) return recorded;
  try {
    return await showPicture(bunny, video, now);
  } catch (err) {
    if (!(err instanceof BunnyCallFailed)) throw err;
    // Another video, or a story being edited: that failure isn't this job's. Nor is one over
    // another picture, which the write that counts it checks.
    if (!(await needed())) throw new PictureChanged();
    return failJob(db, job, video, err.code, now.wanted ?? null);
  }
}

/**
 * Checked before the writer asks Bunny about a "failed" or "ready" answer, so nothing reaches Bunny
 * for a job that isn't a check of this video: the job (as {@link ANSWER_SQL} checks it), whether it
 * is still open, and whether its file is the person's own upload (no renderOf), still shown by its
 * story.
 */
const BEFORE_BUNNY_SQL = `
  LET $j = (SELECT kind, file, doneAt FROM ONLY type::record('mediaJob', $job));
  IF $j = NONE { THROW 'media_job_not_found' };
  IF <string> record::id($j.file) != $videoId { THROW 'media_job_wrong_video' };
  IF $j.kind != 'check' { THROW 'media_job_not_a_check' };
  LET $f = (SELECT id, story, detachedAt, renderOf FROM ONLY $j.file);
  { open: $j.doneAt = NONE,
    ownUpload: $f != NONE AND $f.renderOf = NONE AND $f.detachedAt = NONE
      AND record::exists($f.story) AND $f.story.mediaFile = $f.id
      AND ($title = NONE OR $title = <string> record::id($f.story)) };`;

async function beforeBunny(
  db: SurrealQueryable,
  job: string,
  video: string,
  title?: string,
): Promise<{ open: boolean; ownUpload: boolean }> {
  const results = await runQuery(db, BEFORE_BUNNY_SQL, {
    job,
    videoId: video,
    title,
  }).catch(refusal);
  return results[results.length - 1] as { open: boolean; ownUpload: boolean };
}

/**
 * What the writer does with a worker's "failed" answer (Part 1a; Joel, 2026-11-10): it doesn't
 * take the worker's word for it (a home PC can never make a file unusable). It asks Bunny itself;
 * unless Bunny says failed too, the answer is set aside (`retry`: the worker leaves the job in the
 * queue, and the next delivery asks again), counting nothing. A confirmed failure makes the file
 * unusable at once (Joel, 2026-11-17: no automatic re-encode): failed, the job given up
 * with errorType file_unusable, and the story sent back to its owner by the database.
 * A Bunny call that fails is the job's failure, as on the render routes ({@link failJob}).
 */
export async function answerFailed(
  db: SurrealQueryable,
  bunny: Pick<WriterBunny, 'videoStatus'>,
  job: string,
  video: string,
  arrivedAt: string,
): Promise<AnswerResult | FailureReply> {
  const failed = () =>
    answerJob(db, job, video, { outcome: 'failed' }, arrivedAt);
  try {
    const { open } = await beforeBunny(db, job, video);
    // A job already ended: the answer is stale, recorded without asking Bunny anything.
    if (!open) return await failed();
    if ((await bunny.videoStatus(video)) !== 'failed') return { retry: true };
    return await failed();
  } catch (err) {
    if (!(err instanceof BunnyCallFailed)) throw err;
    return failJob(db, job, video, err.code);
  }
}

const FAILURE_SQL = `BEGIN TRANSACTION;
  LET $j = (SELECT file, failures, doneAt, outcome FROM ONLY type::record('mediaJob', $job));
  IF $j = NONE { THROW 'media_job_not_found' };
  IF <string> record::id($j.file) != $videoId { THROW 'media_job_wrong_video' };
  IF $overPicture = true {
    LET $story = (SELECT VALUE story FROM ONLY $j.file);
    LET $now = (SELECT mediaFile, image.file AS picture FROM ONLY $story);
    LET $of = IF $pictureOf != NONE { type::record('storyFile', $pictureOf) };
    IF $now.mediaFile != $j.file OR $now.picture != $of { THROW 'picture_changed' };
  };
  LET $n = $j.failures + 1;
  LET $end = $n >= $max;
  IF $j.doneAt = NONE {
    UPDATE type::record('mediaJob', $job) SET failures = $n, lastError = $code,
      doneAt = IF $end { time::now() } ELSE { NONE },
      outcome = IF $end { 'gave_up' } ELSE { NONE },
      errorType = IF $end { $errorType } ELSE { NONE } RETURN NONE;
  };
  IF $j.doneAt != NONE { { retry: false, outcome: $j.outcome } }
    ELSE IF $end { { retry: false, outcome: 'gave_up', ended: true } }
    ELSE { { retry: true } };
  COMMIT TRANSACTION;`;

/**
 * Counts the worker's failure on the job, with its short code. Under {@link MAX_FAILURES}:
 * try again later (the worker doesn't mark it taken, and the queue redelivers it). At the third:
 * the job ends as gave_up, with why ({@link errorTypeOf}: always ours, never the file's; Part 1a),
 * and the worker marks it taken so the story's later jobs carry on. A
 * job that has already ended counts nothing more and is dropped. Refused with
 * {@link MediaJobWrongVideo} if `video` isn't the job's. `picture`: the picture Bunny was asked to
 * show (null: its own frame), when that is what failed; once the story has another picture or
 * video, nothing is counted and it throws {@link PictureChanged}.
 */
export async function failJob(
  db: SurrealQueryable,
  job: string,
  video: string,
  code: string,
  picture?: string | null,
): Promise<FailureReply> {
  return retryOnConflict(
    async () => {
      const results = await runQuery(db, FAILURE_SQL, {
        job,
        videoId: video,
        code,
        errorType: errorTypeOf(code),
        max: MAX_FAILURES,
        overPicture: picture !== undefined,
        pictureOf: picture ?? undefined,
      }).catch(refusal);
      const { ended, ...reply } = results[
        results.length - 2
      ] as FailureReply & {
        ended?: boolean;
      };
      // This failure ended it: the shared ERROR line (the retries rule); the nightly clean-up
      // opens a new check of its file (fn::media::our_problem), up to 3 nights.
      if (ended) {
        writeRetryLimit({
          what: 'media_job',
          id: job,
          tries: MAX_FAILURES,
          then: 'nightly_cleanup',
        });
      }
      return reply.outcome === undefined ? { retry: reply.retry } : reply;
    },
    { record: `mediaJob:${job}` },
  );
}

/** The database's refusals, by their codes, as this file's errors. */
function refusal(err: unknown): never {
  if (err instanceof Error && err.message.includes('picture_not_shown')) {
    throw new PictureNotShown();
  }
  if (err instanceof Error && err.message.includes('picture_changed')) {
    throw new PictureChanged();
  }
  if (err instanceof Error && err.message.includes('media_job_not_found')) {
    throw new MediaJobNotFound();
  }
  if (err instanceof Error && err.message.includes('media_job_wrong_video')) {
    throw new MediaJobWrongVideo();
  }
  if (err instanceof Error && err.message.includes('media_job_not_a_check')) {
    throw new InvalidMediaJobCall('not a check job');
  }
  throw err;
}
