// The transcript step: Parakeet's timed segments in, readable paragraphs out. Pure and without
// dependencies, because it runs on the worker machine right after Parakeet (TC6: rules only, no
// language model). Each rule is REQ-TRN-<NNN> in docs/product/behaviour/transcripts.md, and
// transcript-rules.spec.ts fails when that file and the constants or rule ids below differ.

/** One timed span of Parakeet's output, in seconds (worker.yaml `Segment`). */
export interface Segment {
  start: number;
  end: number;
  text: string;
}

/** One paragraph of the transcript and the time its first segment starts, in seconds. */
export interface Paragraph {
  start: number;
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
// A filler is a whole word: no letter, digit, apostrophe or hyphen touches it ("uh-huh" stays).
const FILLER = new RegExp(
  String.raw`(?<![\p{L}\p{N}'’-])(?:${FILLERS.join('|')})(?![\p{L}\p{N}'’-]),?`,
  'giu',
);

/** REQ-TRN-001 to REQ-TRN-006 and REQ-TRN-008: segments in any order, the detected language. */
export function toParagraphs(
  segments: readonly Segment[],
  language: string | undefined,
): Paragraph[] {
  const removeFillers = isFillerLanguage(language);
  const kept = [...segments]
    .sort((a, b) => a.start - b.start) // REQ-TRN-001
    .map((s) => ({ ...s, text: tidy(s.text, removeFillers) }))
    .filter((s) => /[\p{L}\p{N}]/u.test(s.text)); // REQ-TRN-003

  const paragraphs: Paragraph[] = [];
  let open: { start: number; texts: string[]; words: number } | undefined;
  kept.forEach((segment, i) => {
    const afterSentence = i > 0 && SENTENCE_END.test(kept[i - 1].text);
    // REQ-TRN-004: the first segment of a paragraph always follows a sentence end or nothing.
    const text =
      !open || afterSentence ? capitalise(segment.text) : segment.text;
    open ??= { start: segment.start, texts: [], words: 0 }; // REQ-TRN-006
    open.texts.push(text);
    open.words += text.split(' ').length;
    const next = kept[i + 1];
    if (!next || endsParagraph(segment, next, open.words)) {
      paragraphs.push({ start: open.start, text: open.texts.join(' ') }); // REQ-TRN-001
      open = undefined;
    }
  });
  return paragraphs;
}

/** REQ-TRN-007: the text of a story file's transcript field. */
export function toTranscriptField(paragraphs: readonly Paragraph[]): string {
  return paragraphs.map((p) => `[${clock(p.start)}] ${p.text}`).join('\n\n');
}

// `en`, `EN`, `en-GB` and `en_GB` are English; an unknown language keeps its fillers.
function isFillerLanguage(language: string | undefined): boolean {
  const primary = language?.trim().toLowerCase().split(/[-_]/)[0];
  return (FILLER_LANGUAGES as readonly string[]).includes(primary ?? '');
}

// REQ-TRN-001 (trim, one space) and REQ-TRN-002 (fillers, and the space a filler leaves before
// the sentence end it stood before).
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

// REQ-TRN-005.
function endsParagraph(
  segment: Segment,
  next: Segment,
  words: number,
): boolean {
  if (!SENTENCE_END.test(segment.text)) return false;
  const pause = next.start - segment.end;
  return (
    words >= PARAGRAPH_MAX_WORDS ||
    (words >= PARAGRAPH_MIN_WORDS && pause >= PARAGRAPH_MIN_PAUSE_SECONDS)
  );
}

// REQ-TRN-007: whole seconds, rounded down; m:ss under an hour, h:mm:ss from an hour.
function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
