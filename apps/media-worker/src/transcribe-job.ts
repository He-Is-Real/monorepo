import {
  InvalidTranscript,
  MAX_CAPTIONS_CHARS,
  parseTranscript,
  type TranscriptParagraph,
} from '@heisreal/contracts/transcript';
import { toWebVtt } from './captions';
import type { Recognition } from './recogniser';
import { askSoundLink } from './render-job';
import { toParagraphs } from './transcript-rules';
import type { Delivery, JobDeps, JobEnd, MediaJob } from './worker';
import { isStatus, statusOf } from './writer';

/**
 * A transcribe job (TC1 to TC6; REQ-TRN-010, REQ-TRN-013): read the file's sound through the
 * writer's 2-minute links, recognise its speech, make the transcript (the transcript step,
 * transcript-rules.ts) and the captions (every word, captions.ts), check them, and give the
 * writer all three. One at a time: a job that finds another transcribing goes back to the queue
 * (`busy`, not counted). Transcribe jobs come on their own topic, which only a worker with
 * transcription on pulls (TC9). One that reaches a worker with it off all the same (sent on
 * `media-jobs` before transcribe jobs had their own topic) is marked taken without doing anything
 * (`transcription_off`): the job stays open in the table, and the evening resends and
 * `media-resend-all` send it to `transcribe-jobs`.
 */
export async function transcribeJob(
  job: MediaJob,
  deps: JobDeps,
  end: JobEnd,
): Promise<Delivery> {
  const transcriber = deps.transcriber;
  if (!transcriber)
    return end.done({ step: 'transcription_off', delivery: 'DROP' });
  const giveBack = deps.transcribeSlot.take();
  if (!giveBack) return end.done({ step: 'busy', delivery: 'RETRY' });
  try {
    let stopped: Delivery | undefined;
    const soundLinks = async (height: number): Promise<string | null> => {
      const link = await askSoundLink(job, height, deps, end);
      if (typeof link === 'string') return link;
      stopped = link.delivery;
      return null;
    };
    let result;
    try {
      result = await transcriber.transcribe(job.videoId, soundLinks);
    } catch {
      return end.fail('worker_error');
    }
    if ('stopped' in result) {
      return stopped ?? end.done({ step: 'sound', delivery: 'RETRY' });
    }
    if ('failure' in result) return end.fail(result.failure);
    // TC9: a worker whose recogniser can't run must not use the job's tries up at the writer: the
    // job goes back to the queue for any worker with transcription on (three times at most from
    // here, then marked taken and left open for the evening resends).
    if ('unavailable' in result) {
      return end.done({
        step: 'recogniser_unavailable',
        code: result.unavailable,
        delivery: 'RETRY',
      });
    }
    const answer = transcriptAnswer(result.recognition);
    if ('failure' in answer) return end.fail(answer.failure);
    return tellTranscript(job, answer, deps, end);
  } finally {
    giveBack();
  }
}

/** The writer's transcribe answer (worker.yaml `TranscriptAnswer`). */
export interface TranscriptAnswer {
  language: string;
  paragraphs: TranscriptParagraph[];
  captions: string;
}

/**
 * The recognition as the writer takes it, checked here first with the writer's own check
 * (libs/contracts transcript.ts), or a short failure code: `no_speech` when the transcript step
 * kept nothing, `transcript_invalid` when the result breaks the transcript's limits.
 */
export function transcriptAnswer(
  recognition: Recognition,
): TranscriptAnswer | { failure: string } {
  const paragraphs = toParagraphs(recognition.segments, recognition.language);
  if (paragraphs.length === 0) return { failure: 'no_speech' };
  const captions = toWebVtt(recognition.segments);
  if (captions.length > MAX_CAPTIONS_CHARS) {
    return { failure: 'transcript_invalid' };
  }
  try {
    return {
      language: captionLanguage(recognition.language),
      paragraphs: parseTranscript(paragraphs),
      captions,
    };
  } catch (err) {
    if (err instanceof InvalidTranscript) {
      return { failure: 'transcript_invalid' };
    }
    throw err;
  }
}

/**
 * The captions' language at the video host: the detected language's primary code in lower case
 * (`en-GB` is `en`), or `und` (undetermined) when there is none the host takes.
 */
export function captionLanguage(language: string | undefined): string {
  const primary = language?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return /^[a-z]{2,3}$/.test(primary) ? primary : 'und';
}

/** Gives the writer the transcript; its reply decides the job's delivery. */
async function tellTranscript(
  job: MediaJob,
  answer: TranscriptAnswer,
  deps: JobDeps,
  end: JobEnd,
): Promise<Delivery> {
  const reply = await deps.writer({
    route: 'transcript',
    jobId: job.jobId,
    body: { videoId: job.videoId, ...answer },
  });
  if (isStatus(reply, 200)) {
    const body = reply.body as { outcome?: unknown; retry?: unknown } | null;
    // Bunny wouldn't take the captions: the writer counted the job's failure.
    if (typeof body?.retry === 'boolean') {
      return end.done({
        step: 'transcript',
        code: 'failed',
        delivery: body.retry ? 'RETRY' : 'SUCCESS',
      });
    }
    const outcome = body?.outcome;
    return end.done({
      step: 'transcript',
      code: typeof outcome === 'string' ? outcome : '?',
      delivery: 'SUCCESS',
    });
  }
  if (isStatus(reply, 404)) {
    return end.done({ step: 'transcript', status: 404, delivery: 'DROP' });
  }
  if (isStatus(reply, 400)) return end.fail('answer_rejected');
  return end.done({
    step: 'transcript',
    status: statusOf(reply),
    delivery: 'RETRY',
  });
}
