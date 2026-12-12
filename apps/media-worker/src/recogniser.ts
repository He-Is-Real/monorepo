import type { Segment } from './transcript-rules';

/**
 * Speech recognition, as the transcribe job uses it (PTR1, REQ-DIR-035: Parakeet TDT 0.6B v3 on
 * our Raspberry Pi). Nothing in this repository runs Parakeet yet: a worker without a recogniser
 * leaves transcribe jobs to one that has it (transcribe-job.ts). Whatever runs it answers this
 * shape: the file's speech as timed segments, in seconds from the start of the file, and the
 * language it detected. It stays on the worker: the writer gets the transcript and captions
 * made from it (worker.yaml `TranscriptAnswer`).
 */
export interface Recognition {
  /**
   * The detected language as an ISO 639 code, optionally with a region (`en`, `en-GB`, `pt`);
   * undefined when the recogniser couldn't tell.
   */
  language: string | undefined;
  /** Every segment it heard, each its start and end in seconds and its words. */
  segments: Segment[];
}

export interface Recogniser {
  /**
   * The speech in `soundFile` (an MP4 copy of the story's file in the job's own folder, readable
   * by this user only). Throws when it can't run; the job then fails `recognition_failed`.
   */
  recognise(soundFile: string): Promise<Recognition>;
}
