import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FILLER_LANGUAGES,
  FILLERS,
  PARAGRAPH_MAX_CHARACTERS,
  PARAGRAPH_MAX_WORDS,
  PARAGRAPH_MIN_PAUSE_SECONDS,
  PARAGRAPH_MIN_WORDS,
  type Segment,
  TRANSCRIPT_MAX_CHARACTERS,
  TRANSCRIPT_MAX_PARAGRAPHS,
  TRANSCRIPT_RULE_IDS,
  TranscriptTooLongError,
  toParagraphs,
} from './transcript-rules';

const DOC = 'docs/product/behaviour/transcripts.md';
const MISMATCH = `update ${DOC} (or the code) so they match`;

// Segments one second apart with a pause of `gap` seconds after each.
const timed = (texts: string[], gap = 0.1): Segment[] =>
  texts.map((text, i) => ({ start: i, end: i + 1 - gap, text }));
const texts = (segments: Segment[], language = 'en') =>
  toParagraphs(segments, language).map((p) => p.text);
const words = (n: number, last = 'end.') =>
  ['Word', ...Array.from({ length: n - 2 }, () => 'word'), last].join(' ');

// The first 32 cues of the Raspberry Pi's Parakeet output for a 4-minute test recording
// (project/experiments/transcription-test, video aed43a4b), as the worker gets them.
const PI_CUES: Segment[] = [
  [
    1.826,
    6.866,
    "Hello, my name is Case and I'd like to share with you what God has done for me in my",
  ],
  [6.866, 7.358, 'life.'],
  [8.258, 11.582, 'I was born in the Netherlands, grew up on the countryside.'],
  [12.418, 14.178, 'And uh had a good life.'],
  [14.178, 15.582, 'Uh went to school.'],
  [16.482, 17.63, 'Nice holidays.'],
  [18.146, 20.798, 'Went to university and so it all looked good.'],
  [
    21.842,
    25.842,
    'There was only one issue and that was that I used to suffer from really bad',
  ],
  [25.842, 26.846, 'migraines.'],
  [
    27.714,
    32.794,
    'once a week I was really unwell and so although it looked all looked really good',
  ],
  [
    33.442,
    38.242,
    "Inside I was just wondering how this was all going to work out and I didn't really",
  ],
  [38.242, 39.614, 'know where I was heading.'],
  [39.794, 40.126, 'to'],
  [
    41.282,
    45.922,
    'And uh but God knew of course, God knew and his timing is always perfect.',
  ],
  [
    45.922,
    50.782,
    'So two weeks after I graduated I met this evangelist lady.',
  ],
  [
    51.394,
    55.102,
    'And so she explained the gospel to me in a very simple way.',
  ],
  [55.666, 56.478, 'God loves me.'],
  [57.618, 58.498, 'God loves you.'],
  [58.498, 59.198, 'God loves you.'],
  [
    60.05,
    64.574,
    "The cord is also a cord of holiness and righteousness, and so you're falling short.",
  ],
  [64.818, 65.278, 'Oof.'],
  [66.386, 67.262, 'Gold standard.'],
  [67.538, 69.31, 'And this is why Jesus Christ came.'],
  [69.842, 71.102, 'To pay the price for me.'],
  [71.57, 74.558, 'And so to restore the relation with God.'],
  [
    74.834,
    80.094,
    'And That message just really hit me hard and uh I just believe it.',
  ],
  [
    80.578,
    84.418,
    'Start reading my Bible and I just knew the Bible was the word of God.',
  ],
  [84.418, 85.342, 'It was the truth.'],
  [
    86.322,
    92.482,
    'And uh it was an amazing time and in a time of incredible joy and and and certainty',
  ],
  [92.482, 95.646, 'that despite uh troubles and issues'],
  [96.578, 100.67, 'Um God was always there for me, He was walking beside me.'],
  [101.602, 103.358, 'And I could now look forward.'],
].map(([start, end, text]) => ({ start, end, text }) as Segment);

describe('the transcript step', () => {
  it('turns the Pi’s Parakeet output for a test recording into readable paragraphs with their start times (REQ-TRN-001, REQ-TRN-002, REQ-TRN-003, REQ-TRN-004, REQ-TRN-005, REQ-TRN-006, REQ-TRN-007, REQ-TRN-008)', () => {
    expect(toParagraphs(PI_CUES, 'en')).toEqual([
      {
        startMs: 1826,
        text: "Hello, my name is Case and I'd like to share with you what God has done for me in my life. I was born in the Netherlands, grew up on the countryside. And had a good life. Went to school.",
      },
      {
        startMs: 16482,
        text: "Nice holidays. Went to university and so it all looked good. There was only one issue and that was that I used to suffer from really bad migraines. Once a week I was really unwell and so although it looked all looked really good Inside I was just wondering how this was all going to work out and I didn't really know where I was heading. To And but God knew of course, God knew and his timing is always perfect. So two weeks after I graduated I met this evangelist lady.",
      },
      {
        startMs: 51394,
        text: "And so she explained the gospel to me in a very simple way. God loves me. God loves you. God loves you. The cord is also a cord of holiness and righteousness, and so you're falling short. Oof. Gold standard. And this is why Jesus Christ came.",
      },
      {
        startMs: 69842,
        text: 'To pay the price for me. And so to restore the relation with God. And That message just really hit me hard and I just believe it. Start reading my Bible and I just knew the Bible was the word of God. It was the truth.',
      },
      {
        startMs: 86322,
        text: 'And it was an amazing time and in a time of incredible joy and and and certainty that despite troubles and issues God was always there for me, He was walking beside me. And I could now look forward.',
      },
    ]);
  });

  it('puts segments in time order, trims them and leaves one space between words (REQ-TRN-001)', () => {
    const segments: Segment[] = [
      { start: 2, end: 2.5, text: '  the  second\tone. ' },
      { start: 0, end: 1.9, text: ' First   one, ' },
    ];
    expect(texts(segments)).toEqual(['First one, the second one.']);
  });

  it('removes English fillers in any case, with the comma after them, and nothing else (REQ-TRN-002)', () => {
    const segments = timed([
      'Um, so I uh went UHH there, umm, and erm it was, like, oh, yeah.',
      'Uh-huh, the umbrella and the drum stay, and so does yummy um.',
    ]);
    expect(texts(segments)).toEqual([
      'So I went there, and it was, like, oh, yeah. Uh-huh, the umbrella and the drum stay, and so does yummy.',
    ]);
  });

  it('keeps fillers when the language is not English, and treats any English region as English (REQ-TRN-002)', () => {
    const segments = timed(['Um die Ecke, uh, ging er.']);
    expect(texts(segments, 'de')).toEqual(['Um die Ecke, uh, ging er.']);
    expect(texts(segments, 'pt')).toEqual(['Um die Ecke, uh, ging er.']);
    expect(toParagraphs(segments, undefined)[0].text).toBe(
      'Um die Ecke, uh, ging er.',
    );
    expect(texts(timed(['So, um, yes.']), 'en-GB')).toEqual(['So, yes.']);
    expect(texts(timed(['So, um, yes.']), 'EN')).toEqual(['So, yes.']);
  });

  it('drops a segment left with no words, such as one that was only “Uh.” (REQ-TRN-003)', () => {
    const segments: Segment[] = [
      { start: 0, end: 1, text: 'I went in.' },
      { start: 1, end: 2, text: 'Uh.' },
      { start: 2, end: 3, text: ' ' },
      { start: 3, end: 4, text: 'um,' },
      { start: 4, end: 5, text: 'and sat down.' },
    ];
    expect(toParagraphs(segments, 'en')).toEqual([
      { startMs: 0, text: 'I went in. And sat down.' },
    ]);
  });

  it('capitalises the first letter of a paragraph and after a sentence end, and nowhere else (REQ-TRN-004)', () => {
    const segments = timed([
      '“and so',
      'it began?',
      'yes!',
      'then',
      'more.',
      '1990 was the year.',
      'éclairs too.',
    ]);
    expect(texts(segments)).toEqual([
      '“And so it began? Yes! Then more. 1990 was the year. Éclairs too.',
    ]);
  });

  it('starts a paragraph at a sentence end with a pause once it has the minimum words, or at the maximum without one (REQ-TRN-005)', () => {
    const before = PARAGRAPH_MIN_WORDS - 1;
    const pause = PARAGRAPH_MIN_PAUSE_SECONDS;
    const at = (start: number, end: number, text: string): Segment => ({
      start,
      end,
      text,
    });
    // Too few words for a pause to count.
    expect(
      texts([at(0, 10, words(before)), at(10 + pause, 11, 'Next.')]),
    ).toHaveLength(1);
    // Enough words, but the pause is short.
    expect(
      texts([
        at(0, 10, words(PARAGRAPH_MIN_WORDS)),
        at(10 + pause - 0.01, 11, 'Next.'),
      ]),
    ).toHaveLength(1);
    // Enough words and the pause: a new paragraph.
    expect(
      texts([
        at(0, 10, words(PARAGRAPH_MIN_WORDS)),
        at(10 + pause, 11, 'Next.'),
      ]),
    ).toEqual([words(PARAGRAPH_MIN_WORDS), 'Next.']);
    // Enough words and the pause, but no sentence end.
    expect(
      texts([
        at(0, 10, words(PARAGRAPH_MIN_WORDS, 'end')),
        at(11, 12, 'next.'),
      ]),
    ).toHaveLength(1);
    // No pause at all, but the maximum reached at a sentence end.
    expect(
      texts([
        at(0, 10, words(PARAGRAPH_MAX_WORDS - 1, 'and')),
        at(10, 11, 'more.'),
        at(11, 12, 'Next.'),
      ]),
    ).toHaveLength(2);
    expect(
      texts([
        at(0, 10, words(PARAGRAPH_MAX_WORDS - 2, 'and')),
        at(10, 11, 'more.'),
        at(11, 12, 'Next.'),
      ]),
    ).toHaveLength(1);
  });

  it('gives each paragraph its first segment’s start in whole milliseconds, rounded down (REQ-TRN-006)', () => {
    const segments: Segment[] = [
      { start: 3.2509, end: 9, text: words(PARAGRAPH_MAX_WORDS) },
      { start: 9.5, end: 10, text: words(PARAGRAPH_MAX_WORDS) },
      { start: 3725.9999, end: 3726, text: 'Next.' },
    ];
    expect(toParagraphs(segments, 'en').map((p) => p.startMs)).toEqual([
      3250, 9500, 3725999,
    ]);
  });

  it('gives paragraphs with strictly increasing starts and each text on one line (REQ-TRN-007)', () => {
    const segments: Segment[] = [
      { start: 0, end: 0, text: words(PARAGRAPH_MAX_WORDS) },
      { start: 0, end: 1, text: 'Same start.\nSo the same paragraph.' },
      { start: 1, end: 2, text: words(PARAGRAPH_MAX_WORDS) },
      { start: 2.5, end: 3, text: 'Line\r\none.' },
    ];
    const paragraphs = toParagraphs(segments, 'en');
    expect(paragraphs.map((p) => p.startMs)).toEqual([0, 1000, 2500]);
    for (const p of paragraphs)
      expect(Object.keys(p).sort()).toEqual(['startMs', 'text']);
    for (const p of paragraphs) expect(p.text).not.toMatch(/[\r\n]/);
    expect(toParagraphs([], 'en')).toEqual([]);
  });

  it('starts a paragraph before a segment that would take it past its character limit, and refuses an over-long transcript whole (REQ-TRN-009)', () => {
    // Sentences with no sentence end, so only the character limit can end a paragraph.
    const chunk = 'a'.repeat(999);
    const long = timed(Array.from({ length: 12 }, () => chunk));
    const paragraphs = toParagraphs(long, 'en');
    expect(paragraphs.map((p) => p.text.length)).toEqual([9999, 1999]);
    expect(
      paragraphs.every((p) => p.text.length <= PARAGRAPH_MAX_CHARACTERS),
    ).toBe(true);
    // Exactly at the limit fits.
    const exact = timed(['a'.repeat(4999), 'a'.repeat(5000)]);
    expect(toParagraphs(exact, 'en').map((p) => p.text.length)).toEqual([
      PARAGRAPH_MAX_CHARACTERS,
    ]);
    // One segment longer than a paragraph may be.
    expect(() =>
      toParagraphs(timed(['a'.repeat(PARAGRAPH_MAX_CHARACTERS + 1)]), 'en'),
    ).toThrow(TranscriptTooLongError);
    // More paragraphs than a transcript may hold. Under REQ-TRN-005 every paragraph but the last has
    // at least 40 words, so the character limit is passed first; either way it is refused whole.
    const many = Array.from(
      { length: TRANSCRIPT_MAX_PARAGRAPHS + 1 },
      (_, i) => ({
        start: i * 10,
        end: i * 10 + 1,
        text: words(PARAGRAPH_MAX_WORDS),
      }),
    );
    expect(() => toParagraphs(many, 'en')).toThrow(TranscriptTooLongError);
    // More characters in all than a transcript may hold.
    const big = timed(
      Array.from(
        { length: TRANSCRIPT_MAX_CHARACTERS / 1000 + 1 },
        // 1,000 characters and 40 words each, after a pause: one paragraph each.
        () => words(PARAGRAPH_MIN_WORDS, `${'e'.repeat(804)}.`),
      ),
      1,
    );
    expect(() => toParagraphs(big, 'en')).toThrow(TranscriptTooLongError);
    expect(
      toParagraphs(big.slice(1), 'en').reduce((n, p) => n + p.text.length, 0),
    ).toBe(TRANSCRIPT_MAX_CHARACTERS);
  });

  it('changes, adds and reorders no other word, keeping repeats and misheard words (REQ-TRN-008)', () => {
    const said = 'Kees said and and and the cord is holy; Gold standard, Case.';
    expect(texts(timed([said]))).toEqual([said]);
  });
});

// The rules file and this code describe the same rules: a change to one without the other fails here.
describe('the rules file and the transcript step agree', () => {
  const doc = readFileSync(join(__dirname, '..', '..', '..', DOC), 'utf8');
  const section =
    doc.split(/^## /m).find((s) => s.startsWith('The transcript step\n')) ?? '';
  const rules = new Map(
    [...section.matchAll(/^- \*\*(REQ-TRN-\d{3})\*\* (.+)$/gm)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  const rule = (id: string) => rules.get(id) ?? '';
  const backticked = (text: string) =>
    [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

  it('has the same rule ids in the file as in the code', () => {
    expect([...rules.keys()].sort(), MISMATCH).toEqual(
      [...TRANSCRIPT_RULE_IDS].sort(),
    );
  });

  it('has a test ending in each rule id', () => {
    const spec = readFileSync(
      join(__dirname, 'transcript-rules.spec.ts'),
      'utf8',
    );
    const proven = new Set(
      [...spec.matchAll(/\(((?:REQ-TRN-\d{3}(?:, )?)+)\)['"`],/g)].flatMap(
        (m) => m[1].split(', '),
      ),
    );
    for (const id of rules.keys())
      expect(
        proven.has(id),
        `${id} has no test whose name ends with it; add one, or ${MISMATCH}`,
      ).toBe(true);
  });

  it('names the same fillers and languages', () => {
    const line = rule('REQ-TRN-002');
    const fillers = line.match(/whole words (.+?) in any case/)?.[1] ?? '';
    const languages = line.match(/\((`[^)]*)\)/)?.[1] ?? '';
    expect(backticked(fillers), MISMATCH).toEqual([...FILLERS]);
    expect(backticked(languages), MISMATCH).toEqual([...FILLER_LANGUAGES]);
  });

  it('gives the same paragraph thresholds', () => {
    const line = rule('REQ-TRN-005').replace(/ \[[^\]]+\]$/, '');
    const numbers = (line.match(/\d+(?:\.\d+)?/g) ?? [])
      .map(Number)
      .sort((a, b) => a - b);
    expect(numbers, MISMATCH).toEqual(
      [
        PARAGRAPH_MIN_PAUSE_SECONDS,
        PARAGRAPH_MIN_WORDS,
        PARAGRAPH_MAX_WORDS,
      ].sort((a, b) => a - b),
    );
    expect(line, MISMATCH).toContain(`at least ${PARAGRAPH_MIN_WORDS} words`);
    expect(line, MISMATCH).toContain(
      `at least ${PARAGRAPH_MIN_PAUSE_SECONDS} seconds`,
    );
    expect(line, MISMATCH).toContain(`at least ${PARAGRAPH_MAX_WORDS} words`);
  });

  it('gives the same output limits', () => {
    const line = rule('REQ-TRN-009').replace(/ \[[^\]]+\]$/, '');
    const numbers = (line.match(/\d[\d,]*/g) ?? [])
      .map((n) => Number(n.replace(/,/g, '')))
      .sort((a, b) => a - b);
    expect(numbers, MISMATCH).toEqual(
      [
        PARAGRAPH_MAX_CHARACTERS,
        TRANSCRIPT_MAX_PARAGRAPHS,
        TRANSCRIPT_MAX_CHARACTERS,
      ].sort((a, b) => a - b),
    );
    const n = (x: number) => x.toLocaleString('en-GB');
    expect(line, MISMATCH).toContain(
      `past ${n(PARAGRAPH_MAX_CHARACTERS)} characters`,
    );
    expect(line, MISMATCH).toContain(
      `over ${n(TRANSCRIPT_MAX_PARAGRAPHS)} paragraphs`,
    );
    expect(line, MISMATCH).toContain(
      `${n(TRANSCRIPT_MAX_CHARACTERS)} characters in all`,
    );
  });

  it('describes the output as paragraphs with a start in milliseconds and a text', () => {
    expect(rule('REQ-TRN-006'), MISMATCH).toContain('whole milliseconds');
    expect(rule('REQ-TRN-007'), MISMATCH).toContain(
      'each with its start in milliseconds and its text on one line, starts strictly increasing',
    );
    const sample = toParagraphs([{ start: 1.5, end: 2, text: 'Hello.' }], 'en');
    expect(sample, MISMATCH).toEqual([{ startMs: 1500, text: 'Hello.' }]);
  });
});
