import { withheldError } from './withheld-error';

/** What an error's log line may keep where nothing sent may be logged (AIM-8, AITD-4). */
describe('withheldError', () => {
  const FAKE_FRAME = '    at Wibble (wibble.ts:1:2)';

  it('keeps the type, the code and the frames, and nothing of the message, a line like a frame included', () => {
    const err = Object.assign(new TypeError(`Wibble\n${FAKE_FRAME}`), {
      code: 42,
    });
    const { name, message, stack } = withheldError(err);
    expect(name).toBe('TypeError');
    expect(stack).toMatch(
      /^TypeError \(42\): message withheld\n {4}at .+withheld-error\.spec/,
    );
    expect(`${message}${stack}`).not.toMatch(/wibble/i);
  });

  it('keeps no frames when the stack holds another message than the error', () => {
    const err = new Error(`Wibble\n${FAKE_FRAME}`);
    // Read first: a source-map hook (Vitest's) writes the stack only when it is asked for.
    expect(err.stack).toContain('Wibble');
    err.message = 'changed since';
    expect(withheldError(err).stack).toBe('Error: message withheld');
  });

  it.each([
    [Object.assign(new Error('x'), { name: 'Wibble words' })],
    [Object.assign(new Error('x'), { code: 'Wibble words' })],
    [Object.assign(new Error('x'), { code: { wibble: 1 } })],
    ['Wibble words'],
    [Object.create(null)],
  ])(
    'a name, a code or a thrown value that isn’t one word is left out',
    (err) => {
      expect(withheldError(err).stack).toMatch(/^Error: message withheld/);
      expect(withheldError(err).stack).not.toMatch(/wibble/i);
    },
  );
  it('names the query and the statement that failed, and nothing else the error carries', () => {
    const failed = Object.assign(new Error('refused the value Wibble'), {
      name: 'DatabaseQueryError',
      statement: 2,
      query: 'UPDATE ratingTestStory',
    });
    expect(withheldError(failed).stack?.split('\n')[0]).toBe(
      'DatabaseQueryError: message withheld (UPDATE ratingTestStory, statement 2)',
    );
    const odd = Object.assign(new Error('x'), {
      statement: 'Wibble',
      query: 'SELECT a sentence about Wibble',
    });
    expect(withheldError(odd).stack?.split('\n')[0]).toBe(
      'Error: message withheld',
    );
  });
});
