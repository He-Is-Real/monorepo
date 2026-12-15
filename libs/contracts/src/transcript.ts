/**
 * A story file's transcript as it travels from the media worker to the result writer and into
 * the database (TC1, REQ-TRN-007; worker.yaml `TranscriptAnswer`): a list of paragraphs, each its
 * start in whole milliseconds from the start of the file and its text on one line. The worker
 * checks its list with {@link parseTranscript} before sending it, the writer checks what it
 * receives with the same function, and the database checks it once more
 * (fn::transcript::valid in libs/database/schema/schema-04-stories.surql, with the same numbers).
 */

/** One paragraph of a transcript. */
export interface TranscriptParagraph {
  /** Where it starts, in whole milliseconds from the start of the file, 0 or more. */
  startMs: number;
  /** Its words on one line, 1 to {@link MAX_PARAGRAPH_CHARS} characters. */
  text: string;
}

/**
 * The most text a transcript holds, all paragraphs together: about three hours of fast speech,
 * the longest file the upload ceilings allow (fn::settings::upload_ceilings, 10,800 seconds).
 */
export const MAX_TRANSCRIPT_CHARS = 200_000;
/** The longest paragraph: about ten minutes of speech with no sentence end. */
export const MAX_PARAGRAPH_CHARS = 10_000;
/**
 * The fewest characters a paragraph other than the last can have: REQ-TRN-005 ends a paragraph
 * only once it has 40 words, and 40 one-letter words joined by single spaces are 79 characters.
 */
export const MIN_FULL_PARAGRAPH_CHARS = 2 * 40 - 1;
/**
 * The most paragraphs, derived from {@link MAX_TRANSCRIPT_CHARS} so the two limits agree: every
 * paragraph but the last holds at least {@link MIN_FULL_PARAGRAPH_CHARS} characters, so at most
 * 1 + floor(199,999 / 79) = 2,532 fit. It only stops a list that didn't come from the transcript
 * step.
 */
export const MAX_PARAGRAPHS =
  1 + Math.floor((MAX_TRANSCRIPT_CHARS - 1) / MIN_FULL_PARAGRAPH_CHARS);

/**
 * The longest captions file the worker sends with a transcript (WebVTT, every word kept; stored
 * on the file, TC16, and checked again by the database's fn::captions::valid):
 * every word of the longest transcript, fillers too, and a time line per cue, with room to spare.
 */
export const MAX_CAPTIONS_CHARS = 1_000_000;

/** Why a list isn't a transcript, in our own words (never the text itself). */
export class InvalidTranscript extends Error {
  override name = 'InvalidTranscript';
}

const LINE_BREAK = /[\r\n]/;

/**
 * `input` as a transcript, or {@link InvalidTranscript}: an array of 1 to {@link MAX_PARAGRAPHS}
 * objects with exactly the keys `startMs` and `text`; each `startMs` a whole number from 0 up
 * (a safe integer), strictly increasing; each `text` a string of 1 to
 * {@link MAX_PARAGRAPH_CHARS} characters with no line break; at most
 * {@link MAX_TRANSCRIPT_CHARS} characters of text in all. Lengths are counted in Unicode code
 * points, as the database counts them.
 */
export function parseTranscript(input: unknown): TranscriptParagraph[] {
  if (!Array.isArray(input)) throw new InvalidTranscript('not a list');
  if (input.length < 1 || input.length > MAX_PARAGRAPHS) {
    throw new InvalidTranscript(
      `a transcript has 1 to ${MAX_PARAGRAPHS} paragraphs`,
    );
  }
  const paragraphs: TranscriptParagraph[] = [];
  let total = 0;
  for (const item of input as unknown[]) {
    const p = parseParagraph(item);
    const last = paragraphs.at(-1);
    if (last && p.startMs <= last.startMs) {
      throw new InvalidTranscript('paragraph starts must strictly increase');
    }
    total += codePoints(p.text);
    paragraphs.push(p);
  }
  if (total > MAX_TRANSCRIPT_CHARS) {
    throw new InvalidTranscript(
      `a transcript holds at most ${MAX_TRANSCRIPT_CHARS} characters`,
    );
  }
  return paragraphs;
}

function parseParagraph(item: unknown): TranscriptParagraph {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new InvalidTranscript('a paragraph is an object');
  }
  const keys = Object.keys(item).sort();
  if (keys.length !== 2 || keys[0] !== 'startMs' || keys[1] !== 'text') {
    throw new InvalidTranscript('a paragraph has exactly startMs and text');
  }
  const { startMs, text } = item as Record<string, unknown>;
  if (
    typeof startMs !== 'number' ||
    !Number.isSafeInteger(startMs) ||
    startMs < 0
  ) {
    throw new InvalidTranscript('startMs is a whole number from 0');
  }
  if (typeof text !== 'string') {
    throw new InvalidTranscript('text is a string');
  }
  const length = codePoints(text);
  if (length < 1 || length > MAX_PARAGRAPH_CHARS || LINE_BREAK.test(text)) {
    throw new InvalidTranscript(
      `text is 1 to ${MAX_PARAGRAPH_CHARS} characters on one line`,
    );
  }
  return { startMs, text };
}

const codePoints = (text: string) => [...text].length;
