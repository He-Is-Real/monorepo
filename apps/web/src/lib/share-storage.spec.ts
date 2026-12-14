import {
  forgetShareStorageExcept,
  forgetShareStorageOf,
  holdOf,
  setShareItem,
} from './share-storage';

// What the share flow writes in this tab is only ever written for someone still signed in here
// (REQ-SAV-007): work started before they were forgotten writes nothing after.

const KEY = 'heisreal:share:person_1:new';

beforeEach(() => {
  window.sessionStorage.clear();
  forgetShareStorageExcept('person_1');
});

describe('setShareItem', () => {
  it('writes nothing for work started before its person signed out, even once they sign back in; new work writes (REQ-SAV-007)', () => {
    const before = holdOf('person_1');
    forgetShareStorageExcept(null);
    expect(setShareItem(before, KEY, '1')).toBe(false);
    expect(setShareItem(holdOf('person_1'), KEY, '1')).toBe(false);

    forgetShareStorageExcept('person_1'); // the same person signs back in
    expect(setShareItem(before, KEY, '1')).toBe(false);
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    expect(setShareItem(holdOf('person_1'), KEY, '2')).toBe(true);
    expect(window.sessionStorage.getItem(KEY)).toBe('2');
  });

  it('forgetting someone else leaves this person’s work writing (REQ-SAV-007)', () => {
    const mine = holdOf('person_1');
    forgetShareStorageOf('person_2');
    forgetShareStorageExcept('person_1');
    expect(setShareItem(mine, KEY, '1')).toBe(true);
  });

  it('writes under its own person’s keys only (REQ-SAV-007)', () => {
    expect(
      setShareItem(holdOf('person_1'), 'heisreal:share:person_2:new', '1'),
    ).toBe(false);
  });
});
