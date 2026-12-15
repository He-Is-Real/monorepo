import type { Segment } from './transcript-rules';

/**
 * The captions the video host shows while the story is published (TC13, REQ-TRN-013): a WebVTT file with one cue per segment
 * of the speech recognition, every word kept (no filler is removed: that is the transcript
 * step's, REQ-TRN-002, not the captions'). Each cue's text is the segment's, on one line, with
 * WebVTT's three special characters escaped, so no text can end a cue or start markup. Segments
 * go in time order; one with no text is left out; a cue always ends after it starts.
 */
export function toWebVtt(segments: readonly Segment[]): string {
  const cues = [...segments]
    .sort((a, b) => a.start - b.start)
    .map((s) => ({
      startMs: toMs(s.start),
      endMs: toMs(s.end),
      text: escape(s.text.replace(/\s+/g, ' ').trim()),
    }))
    .filter((c) => c.text !== '')
    .map(
      (c) =>
        `${timestamp(c.startMs)} --> ${timestamp(Math.max(c.endMs, c.startMs + 1))}\n${c.text}`,
    );
  return ['WEBVTT', ...cues].join('\n\n') + '\n';
}

// WebVTT's cue text: `&`, `<` and `>` are escaped (`-->` then can't appear either).
const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Whole milliseconds, rounded down, as the transcript's starts (REQ-TRN-006).
const toMs = (seconds: number) =>
  Math.max(0, Math.floor(seconds * 1000 + 1e-6));

/** `HH:MM:SS.mmm`, WebVTT's timestamp with the hours always written. */
function timestamp(ms: number): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}
