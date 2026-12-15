import { unsavedWords } from '@/components/share/leave-warning';
import { EMPTY_FIELDS } from '@/components/share/share-api';
import {
  forgetShareStorageExcept,
  forgetShareStorageOf,
  getShareItem,
  holdOf,
  removeShareItem,
  setShareItem,
  shareKeysOf,
} from './share-storage';

// What the share flow keeps in this tab is only ever kept for someone still signed in here
// (REQ-SAV-007): work started before they were forgotten keeps nothing after. What the browser's
// storage refuses is kept by the page and read the same.

const KEY = 'heisreal:share:person_1:new';
const OTHER = 'heisreal:share:person_1:story_2';

/** The browser refuses `what` (all of the tab's storage when blocked; only writes when full). */
function refuse(...what: ('setItem' | 'getItem' | 'removeItem' | 'key')[]) {
  const spies = what.map((name) =>
    jest.spyOn(Storage.prototype, name).mockImplementation(() => {
      throw new DOMException('Refused', 'SecurityError');
    }),
  );
  return () => spies.forEach((spy) => spy.mockRestore());
}
const block = () => refuse('setItem', 'getItem', 'removeItem', 'key');

const keep = (key: string, value: string) =>
  setShareItem(holdOf('person_1'), key, value);

beforeEach(() => {
  jest.restoreAllMocks();
  forgetShareStorageExcept(null);
  window.sessionStorage.clear();
  forgetShareStorageExcept('person_1');
});

describe('setShareItem', () => {
  it.each([
    ['takes it', () => () => undefined],
    ['refuses it', block],
  ])(
    'keeps nothing for work started before its person signed out, even once they sign back in; new work is kept, when storage %s (REQ-SAV-007)',
    (_, start) => {
      const end = start();
      const before = holdOf('person_1');
      forgetShareStorageExcept(null);
      setShareItem(before, KEY, '1');
      keep(KEY, '1');
      expect(getShareItem(KEY)).toBeNull();

      forgetShareStorageExcept('person_1'); // the same person signs back in
      setShareItem(before, KEY, '1');
      expect(getShareItem(KEY)).toBeNull();
      keep(KEY, '2');
      expect(getShareItem(KEY)).toBe('2');
      end();
    },
  );

  it('forgetting someone else leaves this person’s work kept (REQ-SAV-007)', () => {
    const mine = holdOf('person_1');
    forgetShareStorageOf('person_2');
    forgetShareStorageExcept('person_1');
    setShareItem(mine, KEY, '1');
    expect(getShareItem(KEY)).toBe('1');
  });

  it('keeps under its own person’s keys only (REQ-SAV-007)', () => {
    keep('heisreal:share:person_2:new', '1');
    expect(getShareItem('heisreal:share:person_2:new')).toBeNull();
  });
});

describe('what storage refuses', () => {
  it('is read as last set, never an older copy in storage (REQ-SHR-034)', () => {
    keep(KEY, 'older');
    const end = refuse('setItem'); // full
    keep(KEY, 'newer');
    expect(window.sessionStorage.getItem(KEY)).toBe('older');
    expect(getShareItem(KEY)).toBe('newer');
    expect(shareKeysOf('person_1')).toEqual([KEY]);
    end();
    expect(getShareItem(KEY)).toBe('newer');
  });

  it('once removed, is gone: an older copy storage won’t delete is never read again (REQ-SAV-006, REQ-SAV-008)', () => {
    keep(KEY, 'older');
    const end = refuse('setItem', 'removeItem');
    keep(KEY, 'newer');
    removeShareItem(KEY);
    end();
    expect(getShareItem(KEY)).toBeNull();
    expect(shareKeysOf('person_1')).toEqual([]);
    // Storage works again: the older copy goes from there too.
    keep(OTHER, '1');
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it('goes to storage once it works again, so it lasts a page load (REQ-SHR-034)', () => {
    const end = block();
    keep(KEY, '1');
    keep(OTHER, '2');
    end();
    removeShareItem('heisreal:share:person_1:kept:story_3');
    expect(window.sessionStorage.getItem(KEY)).toBe('1');
    expect(window.sessionStorage.getItem(OTHER)).toBe('2');
  });

  it.each([
    ['signing out', () => forgetShareStorageExcept(null)],
    ['another person', () => forgetShareStorageExcept('person_2')],
    ['a deleted account', () => forgetShareStorageOf('person_1')],
  ])(
    'what it held before it was blocked goes with %s as soon as it works again, and what is kept since stays (REQ-SAV-007, REQ-SAV-008)',
    (_, leave) => {
      keep(KEY, 'theirs');
      keep(OTHER, 'theirs');
      window.sessionStorage.setItem('another-feature', '1');
      const end = block();
      leave();
      forgetShareStorageExcept('person_1'); // signed in again, storage still blocked
      keep(OTHER, 'new');
      end();
      expect(getShareItem(KEY)).toBeNull();
      expect(window.sessionStorage.getItem(KEY)).toBeNull();
      expect(shareKeysOf('person_1')).toEqual([OTHER]);
      expect(getShareItem(OTHER)).toBe('new');
      keep(KEY, 'newer');
      expect(window.sessionStorage.getItem(KEY)).toBe('newer');
      expect(window.sessionStorage.getItem(OTHER)).toBe('new');
      expect(window.sessionStorage.getItem('another-feature')).toBe('1');
    },
  );

  it('a full page load starts with nothing the page kept (REQ-SAV-007)', async () => {
    const end = block();
    keep(KEY, '1');
    end();
    await jest.isolateModulesAsync(async () => {
      const anew = await import('./share-storage');
      anew.forgetShareStorageExcept('person_1');
      expect(anew.getShareItem(KEY)).toBeNull();
    });
  });

  it.each([
    ['signing out', () => forgetShareStorageExcept(null)],
    ['another person', () => forgetShareStorageExcept('person_2')],
    ['a deleted account', () => forgetShareStorageOf('person_1')],
  ])(
    'goes with %s, and nothing is asked when the person is back with everything saved (REQ-SAV-007, REQ-SAV-008)',
    (_, leave) => {
      const end = block();
      const unsaved = {
        draftId: 'story_1',
        saved: EMPTY_FIELDS,
        local: { ...EMPTY_FIELDS, title: 'Mine' },
      };
      keep('heisreal:share:person_1:story_1', JSON.stringify(unsaved));
      keep(
        'heisreal:share:person_1:kept:story_1',
        JSON.stringify([{ field: 'title', text: 'Mine' }]),
      );
      expect(unsavedWords('person_1')).toBe(true);

      leave();
      forgetShareStorageExcept('person_1'); // signed in again
      expect(unsavedWords('person_1')).toBe(false);
      end();
      expect(shareKeysOf('person_1')).toEqual([]);
    },
  );
});
