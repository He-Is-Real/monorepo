import type { Storage } from '@google-cloud/storage';
import {
  nonsense,
  NONSENSE_WORDS,
  nonsenseFiles,
} from '../../../testing/nonsense';
import { RefusedError } from '../config';
import { loadPrivateFiles } from './files';

/** A bucket holding these files; any other answers 404, as Cloud Storage does. */
const load = (files: Record<string, string>) =>
  loadPrivateFiles('a-bucket', {
    bucket: () => ({
      file: (name: string) => ({
        download: async () => {
          if (!(name in files))
            throw Object.assign(new Error('No such object'), { code: 404 });
          return [Buffer.from(files[name])];
        },
      }),
    }),
  } as unknown as Pick<Storage, 'bucket'>);

/** The refusal's message, which never holds a word or range of the files. */
const refusal = async (files: Record<string, string>) => {
  const err = await load(files).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RefusedError);
  const { message } = err as Error;
  expect(message).not.toMatch(NONSENSE_WORDS);
  return message;
};

/** The nonsense files with one story, or the configuration, changed. */
const withStory = (change: Record<string, unknown>, at = 0) => {
  const set = nonsense();
  Object.assign(set.testStories[at], change);
  return nonsenseFiles(set);
};
const withConfig = (change: Record<string, unknown>) => {
  const set = nonsense();
  Object.assign(set.aiConfig, change);
  return nonsenseFiles(set);
};

describe('the private files a reset loads', () => {
  it('are read from the bucket, however many stories there are', async () => {
    expect(await load(nonsenseFiles())).toEqual(nonsense());
    const one = nonsense();
    one.testStories.length = 1;
    expect(await load(nonsenseFiles(one))).toEqual(one);
  });

  it.each(['test-stories.json', 'ai-config.json'])(
    'are refused without %s, or when it isn’t JSON, naming it',
    async (name) => {
      const { [name]: text, ...other } = nonsenseFiles();
      const missing = await refusal(other);
      expect(missing).toContain(`gs://a-bucket/${name}`);
      expect(missing).toContain('404');
      expect(await refusal({ ...other, [name]: text.slice(0, -9) })).toContain(
        `${name}: isn't valid JSON`,
      );
    },
  );

  const paragraphs = (...starts: number[]) =>
    starts.map((startMs) => ({ startMs, text: 'Quux.' }));
  it.each<[string, Record<string, unknown>, number?]>([
    ['title', { title: 'Zxq '.repeat(36) }],
    ['title', { title: ['plover'] }],
    ['body', { body: '  ' }],
    ['body is missing', { body: undefined }],
    ['transcript is not for a written story', { transcript: paragraphs(0) }],
    ['transcript is missing', { transcript: undefined }, 1],
    ['transcript', { transcript: [] }, 1],
    ['transcript', { transcript: paragraphs(5, 5) }, 1],
    ['transcript', { transcript: paragraphs(0.5) }, 1],
    ['transcript', { transcript: [{ startMs: 0, text: 'Quux\nplover' }] }, 1],
    ['primaryFormat', { primaryFormat: 'wibble' }],
    ['themes', { themes: ['wibble'] }],
    ['themes', { themes: ['hope', 'hope'] }],
    ['expected', { expected: { min: 97, max: 61 } }],
    ['expected', { expected: { min: 61.5, max: 97 } }],
    ['expected', { expected: { min: -61, max: 97 } }],
    ['expected', { expected: { min: 61, max: 197 } }],
    ['expected', { expected: undefined }],
    ['expectedNote', { expectedNote: '' }],
    ['expectedNote', { expectedNote: undefined }],
    ['heldBack', { heldBack: 'quux' }],
    ['has a field other than', { plover: 'https://quux.example' }],
  ])(
    'are refused when a test story breaks a rule, naming its id, field and rule: %s',
    async (problem, change, at = 0) => {
      expect(await refusal(withStory(change, at))).toContain(
        `test-stories.json: ts00${at + 1}: ${problem}`,
      );
    },
  );

  it('name a story by its place when its id is wrong, and say when two share one', async () => {
    expect(await refusal(withStory({ id: 'plover' }, 2))).toContain(
      'test-stories.json: story 3: id',
    );
    expect(await refusal(withStory({ id: 'ts001' }, 2))).toContain(
      "test-stories.json: ts001: id is another story's too",
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ['systemPrompt', { systemPrompt: '' }],
    ['areas', { areas: [] }],
    ['area 1: guidance', { areas: [{ key: 'quux', title: 'Plover' }] }],
    [
      "area 2: key is another area's too",
      {
        areas: [1, 2].map(() => ({ key: 'a', title: 'Quux', guidance: 'Zxq' })),
      },
    ],
    ['model', { model: 7 }],
    ['principles', { principles: '0' }],
    ['has a field other than', { plover: 'quux' }],
  ])(
    'are refused when the configuration breaks a rule: %s',
    async (problem, change) => {
      expect(await refusal(withConfig(change))).toContain(
        `ai-config.json: ${problem}`,
      );
    },
  );

  it('name the problems of both files at once', async () => {
    const message = await refusal({
      'test-stories.json': '[]',
      'ai-config.json': '{}',
    });
    expect(message).toContain("test-stories.json: isn't an object");
    expect(message).toContain('ai-config.json: systemPrompt');
  });
});
