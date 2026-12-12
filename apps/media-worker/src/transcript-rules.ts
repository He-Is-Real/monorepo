// The transcript step: Parakeet's timed segments in, readable paragraphs out. Pure and without
// dependencies, because it runs on the worker machine right after Parakeet (TC6: rules only, no
// language model). Each rule is REQ-TRN-<NNN> in docs/product/behaviour/transcripts.md, and
// transcript-rules.spec.ts fails when that file and the constants or rule ids below differ.

/** One timed span of Parakeet's output, in seconds (recogniser.ts `Recognition`). */
export interface Segment {
  start: number;
  end: number;
  text: string;
}

/** One paragraph of the transcript: where it starts in the file, in whole ms, and its text. */
export interface Paragraph {
  startMs: number;
  text: string;
}

/** The rules this file carries out, one per rule line in transcripts.md's "The transcript step". */
export const TRANSCRIPT_RULE_IDS = [
  'REQ-TRN-001',
  'REQ-TRN-002',
  'REQ-TRN-003',
  'REQ-TRN-004',
  'REQ-TRN-005',
  'REQ-TRN-006',
  'REQ-TRN-007',
  'REQ-TRN-008',
] as const;

/** Languages whose fillers are removed (REQ-TRN-002); "um" is a word in German and Portuguese. */
export const FILLER_LANGUAGES = ['en'] as const;
/** The fillers removed (REQ-TRN-002). */
export const FILLERS = ['uh', 'uhh', 'um', 'umm', 'erm'] as const;
/** A paragraph ends at a sentence end followed by a pause once it has this many words (REQ-TRN-005). */
export const PARAGRAPH_MIN_WORDS = 40;
/** The pause, in seconds, that ends a paragraph of PARAGRAPH_MIN_WORDS words (REQ-TRN-005). */
export const PARAGRAPH_MIN_PAUSE_SECONDS = 0.4;
/** A paragraph ends at the first sentence end once it has this many words, pause or not (REQ-TRN-005). */
export const PARAGRAPH_MAX_WORDS = 100;
const SENTENCE_END = /[.?!]$/;
const MIN_PAUSE_MS = Math.round(PARAGRAPH_MIN_PAUSE_SECONDS * 1000);
// A filler is a whole word: no letter, digit, apostrophe or hyphen touches it ("uh-huh" stays).
const FILLER = new RegExp(
  String.raw`(?<![\p{L}\p{N}'’-])(?:${FILLERS.join('|')})(?![\p{L}\p{N}'’-]),?`,
  'giu',
);

interface Kept {
  startMs: number;
  endMs: number;
  text: string;
}
interface Open {
  startMs: number;
  texts: string[];
  words: number;
}

/**
 * REQ-TRN-001 to REQ-TRN-008: segments in any order and the detected language in; the
 * transcript's paragraphs out, in the shape REQ-TRN-007 gives.
 */
export function toParagraphs(
  segments: readonly Segment[],
  language: string | undefined,
): Paragraph[] {
  const kept = keptSegments(segments, isFillerLanguage(language));
  const paragraphs: Paragraph[] = [];
  let open: Open | undefined;
  kept.forEach((segment, i) => {
    const afterSentence = i > 0 && SENTENCE_END.test(kept[i - 1].text);
    // REQ-TRN-004.
    const text =
      !open || afterSentence ? capitalise(segment.text) : segment.text;
    open = add(open, segment.startMs, text);
    const next = kept[i + 1];
    if (!next || endsParagraph(segment, next, open)) {
      paragraphs.push(close(open));
      open = undefined;
    }
  });
  return paragraphs;
}

// REQ-TRN-001 (order, trim, one space), REQ-TRN-002 (fillers), REQ-TRN-003 (nothing left),
// REQ-TRN-006 (whole milliseconds, rounded down).
function keptSegments(
  segments: readonly Segment[],
  removeFillers: boolean,
): Kept[] {
  return [...segments]
    .sort((a, b) => a.start - b.start)
    .map((s) => ({
      startMs: toMs(s.start),
      endMs: toMs(s.end),
      text: tidy(s.text, removeFillers),
    }))
    .filter((s) => /[\p{L}\p{N}]/u.test(s.text));
}

// `en`, `EN`, `en-GB` and `en_GB` are English; an unknown language keeps its fillers.
function isFillerLanguage(language: string | undefined): boolean {
  const primary = language?.trim().toLowerCase().split(/[-_]/)[0];
  return (FILLER_LANGUAGES as readonly string[]).includes(primary ?? '');
}

// REQ-TRN-001 (trim, one space, so no line breaks) and REQ-TRN-002 (fillers, and the space a
// filler leaves before the sentence end it stood before).
function tidy(text: string, removeFillers: boolean): string {
  const words = removeFillers ? text.replace(FILLER, ' ') : text;
  const spaced = words.replace(/\s+/g, ' ').trim();
  return removeFillers ? spaced.replace(/ ([.?!])/g, '$1') : spaced;
}

// The first letter, after any opening quote or bracket; a digit first is left alone.
function capitalise(text: string): string {
  return text.replace(
    /^([^\p{L}\p{N}]*)(\p{Ll})/u,
    (_, lead, letter: string) => `${lead}${letter.toUpperCase()}`,
  );
}

// REQ-TRN-006: the paragraph starts where its first segment starts.
function add(open: Open | undefined, startMs: number, text: string): Open {
  const paragraph = open ?? { startMs, texts: [], words: 0 };
  paragraph.texts.push(text);
  paragraph.words += text.split(' ').length;
  return paragraph;
}

// REQ-TRN-001: a paragraph's segments joined with one space.
function close(open: Open): Paragraph {
  return { startMs: open.startMs, text: open.texts.join(' ') };
}

// REQ-TRN-005, and REQ-TRN-007's strictly increasing starts.
function endsParagraph(segment: Kept, next: Kept, open: Open): boolean {
  if (!SENTENCE_END.test(segment.text) || next.startMs <= open.startMs)
    return false;
  // In whole milliseconds, so 20 s to 20.4 s is a pause of exactly 400 ms, not 0.3999… s.
  const pauseMs = next.startMs - segment.endMs;
  return (
    open.words >= PARAGRAPH_MAX_WORDS ||
    (open.words >= PARAGRAPH_MIN_WORDS && pauseMs >= MIN_PAUSE_MS)
  );
}

// Whole milliseconds, rounded down; the small nudge keeps 1.826 s (1825.9999… in floating point)
// at 1826 ms.
function toMs(seconds: number): number {
  return Math.max(0, Math.floor(seconds * 1000 + 1e-6));
}
