import { act, renderHook } from '@testing-library/react';
import { readKept, unsavedOf, useKeptChanges } from './draft-kept';
import { EMPTY_FIELDS, type StoryFields } from './share-api';
import { forgetShareStorageExcept, holdOf } from '@/lib/share-storage';

// "Your unsaved changes" (REQ-SAV-006, DH8): which of this tab's words are kept on Reload, and
// how they stay in the tab until Discard. The panel itself is in share.e2e.ts.

const f = (title: string, body: string): StoryFields => ({
  ...EMPTY_FIELDS,
  title,
  body,
});

beforeEach(() => window.sessionStorage.clear());

describe('unsavedOf', () => {
  it('keeps the title and text this tab had not saved (REQ-SAV-006)', () => {
    expect(
      unsavedOf(f('Mine', 'My text.'), f('Old', 'Old.'), f('Theirs', 'Th.')),
    ).toEqual([
      { field: 'title', text: 'Mine' },
      { field: 'body', text: 'My text.' },
    ]);
  });

  it('leaves out a field this tab never changed, or one the latest already says (REQ-SAV-006)', () => {
    expect(
      unsavedOf(f('Old', 'Same.'), f('Old', 'Old.'), f('Theirs', 'Same.')),
    ).toEqual([]);
  });

  it('leaves out a field this tab emptied, and the brief description and first name (REQ-SAV-006)', () => {
    const local = { ...f(' ', 'Old.'), description: 'New', bylineName: 'Ann' };
    expect(unsavedOf(local, f('Old', 'Old.'), f('Old', 'Old.'))).toEqual([]);
  });
});

describe('useKeptChanges', () => {
  it('adds on each Reload, keeps the words in this tab, and Discard removes them (REQ-SAV-006)', () => {
    forgetShareStorageExcept('person_1'); // signed in, as the header does
    const { result, rerender } = renderHook(
      ({ id }) => useKeptChanges('person_1', id),
      { initialProps: { id: 'story_1' as string | null } },
    );
    act(() =>
      result.current.keep(
        holdOf('person_1'),
        'story_1',
        { local: f('Mine', 'First.'), saved: f('Old', 'First.') },
        f('Theirs', 'First.'),
      ),
    );
    act(() =>
      result.current.keep(
        holdOf('person_1'),
        'story_1',
        { local: f('Mine', 'Again.'), saved: f('Theirs', 'First.') },
        f('Theirs', 'Later.'),
      ),
    );
    expect(result.current.changes).toEqual([
      { field: 'title', text: 'Mine' },
      { field: 'body', text: 'Again.' },
    ]);

    // Another draft has its own; back on this one, they are still here.
    rerender({ id: 'story_2' });
    expect(result.current.changes).toEqual([]);
    rerender({ id: 'story_1' });
    expect(result.current.changes).toHaveLength(2);

    act(() => result.current.discard());
    expect(result.current.changes).toEqual([]);
    expect(readKept('person_1', 'story_1')).toEqual([]);
  });

  it('adds on each Reload when the browser’s storage is full, too (REQ-SAV-006)', () => {
    forgetShareStorageExcept('person_1');
    const { result } = renderHook(() => useKeptChanges('person_1', 'story_3'));
    const reloadWith = (text: string) =>
      act(() =>
        result.current.keep(
          holdOf('person_1'),
          'story_3',
          { local: f('Same', text), saved: f('Same', 'Old.') },
          f('Same', 'Theirs.'),
        ),
      );
    reloadWith('First.');
    const full = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('Full', 'QuotaExceededError');
      });
    reloadWith('Second.');
    reloadWith('Third.');
    full.mockRestore();
    expect(result.current.changes.map((c) => c.text)).toEqual([
      'First.',
      'Second.',
      'Third.',
    ]);
    act(() => result.current.discard());
    expect(readKept('person_1', 'story_3')).toEqual([]);
  });

  it('reads nothing from garbled storage (REQ-SAV-006)', () => {
    window.sessionStorage.setItem('heisreal:share:person_1:kept:story_1', '{');
    expect(readKept('person_1', 'story_1')).toEqual([]);
  });
});
