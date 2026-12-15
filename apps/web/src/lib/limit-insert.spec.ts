import { limitInsert } from './limited-field';

// A title box's edits limited to a number of characters (an emoji is one), as a native
// maxLength limits them: only what was typed or pasted is cut (REQ-SHR-038).
describe('limitInsert', () => {
  const full = `${'a'.repeat(9)}Z`;

  it('keeps an edit that fits as it is', () => {
    expect(limitInsert('abc', 'abXc', 3, 10)).toEqual({
      text: 'abXc',
      caret: 3,
    });
  });

  it('refuses a character typed at the start or in the middle of a full box', () => {
    expect(limitInsert(full, `X${full}`, 1, 10)).toEqual({
      text: full,
      caret: 0,
    });
    expect(limitInsert(full, `aaaaYaaaaaZ`, 5, 10)).toEqual({
      text: full,
      caret: 4,
    });
  });

  it('cuts a paste over a selection to the room left, keeping what follows', () => {
    // "Hello world!" with "world" selected, then "bbbbbbbb" pasted: 7 kept, room for 3.
    expect(limitInsert('Hello world!', 'Hello bbbbbbbb!', 14, 10)).toEqual({
      text: 'Hello bbb!',
      caret: 9,
    });
  });

  it('counts an emoji as one and never splits one', () => {
    const nine = 'a'.repeat(9);
    expect(limitInsert(nine, `${nine}🙏`, 11, 10)).toEqual({
      text: `${nine}🙏`,
      caret: 11,
    });
    expect(limitInsert(`${nine}🙏`, `${nine}🙏😀`, 13, 10)).toEqual({
      text: `${nine}🙏`,
      caret: 11,
    });
    // 🙏 and 😀 share their first UTF-16 half: the insert still starts before it.
    expect(limitInsert(`${nine}😀`, `${nine}🙏😀`, 11, 10)).toEqual({
      text: `${nine}😀`,
      caret: 9,
    });
  });

  it('without a caret, takes what lies between the common start and end', () => {
    expect(limitInsert(full, `X${full}`, null, 10)).toEqual({
      text: full,
      caret: 0,
    });
  });
});
