import {
  InvalidTranscript,
  MAX_CAPTIONS_CHARS,
  parseTranscript,
  type TranscriptParagraph,
} from '@heisreal/contracts/transcript';
import { retryOnConflict, runQuery } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';
import { CAPTION_LANGUAGE, type WriterBunny } from './bunny';
import {
  type AnswerOutcome,
  InvalidMediaJobCall,
  MediaJobNotFound,
  MediaJobWrongVideo,
} from './media-jobs';

/**
 * A transcribe job (TC1 to TC5; REQ-TRN-010 to REQ-TRN-013): a video or audio file a story sent
 * for review uses, once Bunny has processed it (storyFile_transcribe opens the job; the writer
 * sends it after the check's answer). The worker asks `sound-link` for a 2-minute link to one MP4
 * copy of the file (render.ts soundLinkFor), runs speech recognition and the transcript step
 * (apps/media-worker transcript-rules.ts), and calls `transcript` with the paragraphs, the
 * detected language and the captions (WebVTT, every word kept). The writer, which alone holds
 * the library key:
 * 1. decides in one transaction whether the job still wants its transcript: a job already ended
 *    answers its outcome; a file its story no longer uses ends it `gone`;
 * 2. puts the captions on the video at Bunny (TC2: never stored in our database);
 * 3. in one transaction, writes the transcript on the file's row and ends the job `applied`
 *    (or answers how it ended meanwhile, writing nothing).
 * Bunny refusing or unreachable counts as the job's failure, like the render routes.
 */

/** The worker's transcribe answer (worker.yaml `TranscriptAnswer`), checked. */
export interface TranscriptAnswer {
  /** The detected language, lower-case ISO 639 (`en`, `de`): the captions' language at Bunny. */
  language: string;
  paragraphs: TranscriptParagraph[];
  /** The captions, a WebVTT file. */
  captions: string;
}

export function parseTranscriptAnswer(input: unknown): TranscriptAnswer {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidMediaJobCall('not an object');
  }
  const { language, paragraphs, captions } = input as Record<string, unknown>;
  if (typeof language !== 'string' || !CAPTION_LANGUAGE.test(language)) {
    throw new InvalidMediaJobCall('a transcript needs its language');
  }
  if (
    typeof captions !== 'string' ||
    !captions.startsWith('WEBVTT') ||
    captions.length > MAX_CAPTIONS_CHARS
  ) {
    throw new InvalidMediaJobCall('a transcript needs its captions as WebVTT');
  }
  try {
    return { language, paragraphs: parseTranscript(paragraphs), captions };
  } catch (err) {
    // Our own words (libs/contracts transcript.ts), never the worker's text.
    if (err instanceof InvalidTranscript) {
      throw new InvalidMediaJobCall(
        `a transcript’s paragraphs: ${err.message}`,
      );
    }
    throw err;
  }
}

/** The captions' name in the player: the language's English name (`English`), or its code. */
export function captionLabel(language: string): string {
  try {
    return (
      new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ??
      language
    );
  } catch {
    return language;
  }
}

/** The job and its file, as both steps read them. */
const READ_JOB = `
  LET $j = (SELECT kind, file, doneAt, outcome FROM ONLY type::record('mediaJob', $job));
  IF $j = NONE { THROW 'media_job_not_found' };
  IF <string> record::id($j.file) != $videoId { THROW 'media_job_wrong_video' };
  IF $j.kind != 'transcribe' { THROW 'media_job_not_a_transcribe' };
  LET $f = (SELECT id, format, story, detachedAt, removedAt FROM ONLY $j.file);
  LET $shown = $f != NONE AND $f.format IN ['video', 'audio'] AND $f.detachedAt = NONE
    AND $f.removedAt = NONE AND record::exists($f.story) AND $f.story.mediaFile = $f.id;`;

/** Step 1: whether to go on, or how the job ended (a file no longer used ends it gone). */
const DECIDE_SQL = `BEGIN TRANSACTION;${READ_JOB}
  LET $decision = IF $j.doneAt != NONE { $j.outcome } ELSE IF !$shown { 'gone' }
    ELSE { 'transcribe' };
  IF $j.doneAt = NONE AND $decision = 'gone' {
    UPDATE type::record('mediaJob', $job) SET doneAt = time::now(), outcome = 'gone' RETURN NONE;
  };
  { decision: $decision };
  COMMIT TRANSACTION;`;

/** Step 3: the transcript on the file and the job's end, together. */
const WRITE_SQL = `BEGIN TRANSACTION;${READ_JOB}
  LET $outcome = IF $j.doneAt != NONE { $j.outcome } ELSE IF !$shown { 'gone' }
    ELSE { 'applied' };
  IF $j.doneAt = NONE AND $outcome = 'applied' {
    UPDATE $f.id SET transcript = $transcript RETURN NONE;
  };
  IF $j.doneAt = NONE {
    UPDATE type::record('mediaJob', $job) SET doneAt = time::now(), outcome = $outcome RETURN NONE;
  };
  { outcome: $outcome };
  COMMIT TRANSACTION;`;

/**
 * The worker's transcript for a transcribe job (steps 1 to 3 above): answers how the job ended.
 * Bunny refusing or unreachable throws BunnyCallFailed (the caller counts it as the job's
 * failure); nothing is written then.
 */
export async function transcriptFor(
  db: SurrealQueryable,
  bunny: Pick<WriterBunny, 'addCaptions'>,
  job: string,
  video: string,
  answer: TranscriptAnswer,
): Promise<{ outcome: AnswerOutcome | 'gave_up' }> {
  const { decision } = await retryOnConflict(
    async () => {
      const results = await runQuery(db, DECIDE_SQL, {
        job,
        videoId: video,
      }).catch(transcribeError);
      return results[results.length - 2] as {
        decision: AnswerOutcome | 'gave_up' | 'transcribe';
      };
    },
    { record: `mediaJob:${job}` },
  );
  if (decision !== 'transcribe') return { outcome: decision };
  await bunny.addCaptions(
    video,
    answer.language,
    captionLabel(answer.language),
    answer.captions,
  );
  return retryOnConflict(
    async () => {
      const results = await runQuery(db, WRITE_SQL, {
        job,
        videoId: video,
        transcript: answer.paragraphs,
      }).catch(transcribeError);
      return results[results.length - 2] as {
        outcome: AnswerOutcome | 'gave_up';
      };
    },
    { record: `mediaJob:${job}` },
  );
}

function transcribeError(err: unknown): never {
  const message = err instanceof Error ? err.message : '';
  if (message.includes('media_job_not_found')) throw new MediaJobNotFound();
  if (message.includes('media_job_wrong_video')) throw new MediaJobWrongVideo();
  if (message.includes('media_job_not_a_transcribe')) {
    throw new InvalidMediaJobCall('not a transcribe job');
  }
  throw err;
}
