import { toWebVtt } from './captions';

/** The captions the video host shows while the story is published (TC13): WebVTT, every word the recogniser heard. */
describe('the captions', () => {
  it('keep every word of every segment, fillers and repeats too, one cue each in time order (REQ-TRN-013)', () => {
    expect(
      toWebVtt([
        { start: 3725.5, end: 3727.25, text: 'and and  and,\nit was\tlate.' },
        { start: 0, end: 1.826, text: '  Um, so.  ' },
        { start: 2, end: 2, text: 'Yes.' },
        { start: 1.9, end: 1.95, text: '   ' },
      ]),
    ).toBe(
      'WEBVTT\n\n' +
        '00:00:00.000 --> 00:00:01.826\nUm, so.\n\n' +
        // A cue always ends after it starts.
        '00:00:02.000 --> 00:00:02.001\nYes.\n\n' +
        '01:02:05.500 --> 01:02:07.250\nand and and, it was late.\n',
    );
  });

  it('escape what would end a cue or start markup, so no spoken text can break the file (REQ-TRN-013)', () => {
    expect(toWebVtt([{ start: 0, end: 1, text: 'A --> B <i>& C' }])).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA --&gt; B &lt;i&gt;&amp; C\n',
    );
  });
});
