import {
  forgetShareStorageExcept,
  getShareItem,
  holdOf,
  setShareItem,
  shareKeysOf,
} from '@/lib/share-storage';
import { noteCreated } from './draft-known';
import { forgetStory, readStored, type Stored } from './draft-storage';
import { EMPTY_FIELDS } from './share-api';

const OWNER = 'person_1';
const PREFIX = `heisreal:share:${OWNER}:`;

beforeEach(() => {
  forgetShareStorageExcept(null);
  window.sessionStorage.clear();
  forgetShareStorageExcept(OWNER);
});

/** A story not created yet, first sent under `createKey`. */
const notCreated = (createKey: string): Stored => ({
  draftId: null,
  version: null,
  saved: EMPTY_FIELDS,
  local: { ...EMPTY_FIELDS, title: 'Mine' },
  createKey,
  createSent: EMPTY_FIELDS,
});
const keep = (key: string, value: unknown) =>
  setShareItem(holdOf(OWNER), PREFIX + key, JSON.stringify(value));

describe('forgetStory', () => {
  it('takes everything kept of that story and nothing of another one (REQ-PRO-021, REQ-SHR-034)', () => {
    const slots = [
      '',
      'known:',
      'kept:',
      'submit:',
      'upload:',
      'upload-request:',
      'image-request:',
      'picture-name:',
    ];
    for (const slot of slots)
      for (const id of ['story1', 'astory1']) keep(`${slot}${id}`, {});
    forgetStory(OWNER, 'story1');
    expect(shareKeysOf(OWNER).sort()).toEqual(
      slots.map((slot) => `${PREFIX}${slot}astory1`).sort(),
    );
  });

  it('takes its copy as a story not created yet, never another new story (REQ-SAV-003, REQ-SHR-034)', () => {
    noteCreated(holdOf(OWNER), 'key_1', 'story1', 1);
    keep('new', notCreated('key_1'));
    forgetStory(OWNER, 'story1');
    expect(readStored(OWNER, null)).toBeNull();

    noteCreated(holdOf(OWNER), 'key_1', 'story1', 1);
    keep('new', notCreated('key_2'));
    forgetStory(OWNER, 'story1');
    expect(getShareItem(`${PREFIX}new`)).not.toBeNull();
  });
});

describe('words kept while a story still had a description (BWF1)', () => {
  const old = (body: string, description: string) => ({
    title: 'Mine',
    body,
    description,
    bylineName: '',
    themeIds: ['hope'],
  });

  it('opens them as one text: a description fills an empty body, and a body with words wins (REQ-SAV-006)', () => {
    keep('story1', {
      ...notCreated('key_1'),
      saved: old('', 'Before.'),
      local: old('', 'Typed since.'),
      createSent: old('Mine.', 'Beside it.'),
    });
    const stored = readStored(OWNER, 'story1');
    expect(stored?.saved.body).toBe('Before.');
    expect(stored?.local).toEqual({
      ...EMPTY_FIELDS,
      title: 'Mine',
      body: 'Typed since.',
      themeIds: ['hope'],
    });
    expect(stored?.createSent?.body).toBe('Mine.');
    expect(JSON.stringify(stored)).not.toContain('description');
  });
});
