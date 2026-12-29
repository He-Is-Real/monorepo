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
  format: 'written',
  picture: null,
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
