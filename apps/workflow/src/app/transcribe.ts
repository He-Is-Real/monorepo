import {
  InvalidTranscript,
  MAX_CAPTIONS_CHARS,
  parseTranscript,
  type TranscriptParagraph,
} from '@heisreal/contracts/transcript';
import { retryOnConflict, runQuery } from '@heisreal/database';
import {
  type BunnyCaptions,
  CAPTION_LANGUAGE,
} from '@heisreal/story-cards/captions';
import {
  newRatingId,
  publishRatingJobs,
  type RatingQueue,
} from '@heisreal/rating-queue';
import { syncVideoCaptions } from '@heisreal/story-cards/captions-store';
import type { SurrealQueryable } from 'surrealdb';
import { InvalidMediaJobCall } from './media-answer';
import {
  type AnswerOutcome,
  MediaJobNotFound,
  MediaJobWrongVideo,
} from './media-jobs';

/**
 * A transcribe job (TC1 to TC5; REQ-TRN-010 to REQ-TRN-013): a video or audio file a story sent
 * for review uses, once Bunny has processed it (storyFile_transcribe opens the job; the writer
 * sends it after the check's answer). The worker asks `sound-link` for a 2-minute link to one MP4
 * copy of the file (render.ts soundLinkFor), runs speech recognition and the transcript step
 * (apps/media-worker transcript-rules.ts), and calls `transcript` with the paragraphs, the
 * detected language and the captions (WebVTT, every word kept). The writer:
 * 1. in one transaction, writes the transcript and the captions (`storyFile.captions`, TC13 and
 *    TC16, owner 2026-12-15) on the file's row and ends the job `applied`, or answers how it
 *    ended (a job already ended answers its outcome; a file its story no longer uses ends it
 *    `gone`, writing nothing);
 * 2. then, the job applied, puts Bunny's captions right for the file (TC13: at Bunny only while
 *    the story is published; story-cards captions.ts): a story already published (an
 *    Admin approved it anyway) gets them at once; any other gets none. That step never
 *    fails the job: a failure is an ERROR line and the nightly run repairs it (TC15 B);
 * 3. and, when this request stored the transcript, asks the AI check to rate the story, which waited
 *    for these words. The same answer sent again (our reply was lost) asks for nothing.
 */

/** The worker's transcribe answer (worker.yaml `TranscriptAnswer`), checked. */
export interface TranscriptAnswer {
  /** The detected language, lower-case ISO 639 (`en`, `de`): the captions' language. */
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

/** The job and its file, as both steps read them. */
const READ_JOB = `
  LET $j = (SELECT kind, file, doneAt, outcome FROM ONLY type::record('mediaJob', $job));
  IF $j = NONE { THROW 'media_job_not_found' };
  IF <string> record::id($j.file) != $videoId { THROW 'media_job_wrong_video' };
  IF $j.kind != 'transcribe' { THROW 'media_job_not_a_transcribe' };
  LET $f = (SELECT id, format, story, detachedAt FROM ONLY $j.file);
  LET $shown = $f != NONE AND $f.format IN ['video', 'audio'] AND $f.detachedAt = NONE
    AND record::exists($f.story) AND $f.story.mediaFile = $f.id;`;

/** The transcript and captions on the file and the job's end, together. */
const WRITE_SQL = `BEGIN TRANSACTION;${READ_JOB}
  LET $outcome = IF $j.doneAt != NONE { $j.outcome } ELSE IF !$shown { 'gone' }
    ELSE { 'applied' };
  IF $j.doneAt = NONE AND $outcome = 'applied' {
    UPDATE $f.id SET transcript = $transcript, captions = $captions RETURN NONE;
  };
  IF $j.doneAt = NONE {
    UPDATE type::record('mediaJob', $job) SET doneAt = time::now(), outcome = $outcome RETURN NONE;
  };
  { outcome: $outcome,
    rate: IF $j.doneAt = NONE AND $outcome = 'applied' { <string> record::id($f.story) } };
  COMMIT TRANSACTION;`;

/**
 * The worker's transcript for a transcribe job (steps 1 to 3 above): answers how the job ended.
 * Bunny off (null): the captions wait for the nightly run.
 */
export async function transcriptFor(
  db: SurrealQueryable,
  bunny: BunnyCaptions | null,
  ratings: RatingQueue,
  job: string,
  video: string,
  answer: TranscriptAnswer,
): Promise<{ outcome: AnswerOutcome | 'gave_up' }> {
  const ended = await retryOnConflict(
    async () => {
      const results = await runQuery(db, WRITE_SQL, {
        job,
        videoId: video,
        transcript: answer.paragraphs,
        captions: { language: answer.language, vtt: answer.captions },
      }).catch(transcribeError);
      return results[results.length - 2] as {
        outcome: AnswerOutcome | 'gave_up';
        /** The story to rate: only when this request stored its transcript. */
        rate?: string | null;
      };
    },
    { record: `mediaJob:${job}` },
  );
  if (ended.outcome === 'applied') {
    await syncVideoCaptions(db, bunny, video, 'transcript');
    if (ended.rate) {
      await publishRatingJobs(ratings, [
        {
          ratingId: newRatingId(),
          subject: { kind: 'story', id: ended.rate },
        },
      ]);
    }
  }
  return { outcome: ended.outcome };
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
