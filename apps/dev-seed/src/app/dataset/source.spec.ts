import type { Storage } from '@google-cloud/storage';
import {
  nonsense,
  NONSENSE_WORDS,
  nonsenseMedia,
} from '../../../testing/nonsense';
import { RefusedError } from '../config';
import { DATASET } from './index';
import { loadSet } from './source';

/** A bucket holding these files; any other answers 404, as Cloud Storage does. */
const bucketOf = (files: Record<string, string>) => {
  const read: string[] = [];
  const storage = {
    bucket: (bucket: string) => ({
      file: (name: string) => ({
        download: async () => {
          read.push(`${bucket}/${name}`);
          if (!(name in files))
            throw Object.assign(new Error('No such object'), { code: 404 });
          return [Buffer.from(files[name])];
        },
      }),
    }),
  } as unknown as Pick<Storage, 'bucket'>;
  return { storage, read };
};
const PRIVATE = { set: 'private', bucket: 'a-bucket' } as const;
const load = (dataset: unknown, media: unknown = nonsenseMedia()) =>
  loadSet(
    PRIVATE,
    bucketOf({
      'dataset.json': JSON.stringify(dataset),
      'bunny-media.json': JSON.stringify(media),
    }).storage,
  );
const refusal = async (loading: Promise<unknown>) => {
  const err = await loading.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RefusedError);
  const { message } = err as Error;
  expect(message).not.toMatch(NONSENSE_WORDS);
  return message;
};

describe('the set a reset loads', () => {
  it('is the repository’s own, with no bucket read, for `repo`', async () => {
    const { storage, read } = bucketOf({});
    const { dataset, media } = await loadSet({ set: 'repo' }, storage);
    expect(dataset).toBe(DATASET);
    expect(media.clips['clip-08']?.kind).toBe('audio');
    expect(read).toEqual([]);
  });

  it('is the bucket’s two files for `private`, clips of minutes included', async () => {
    expect(await load(nonsense())).toEqual({
      dataset: nonsense(),
      media: nonsenseMedia(),
    });
  });

  it('is refused when a file is missing, naming it', async () => {
    const { storage } = bucketOf({
      'dataset.json': JSON.stringify(nonsense()),
    });
    const message = await refusal(loadSet(PRIVATE, storage));
    expect(message).toContain('gs://a-bucket/bunny-media.json');
    expect(message).toContain('404');
  });

  it('is refused when a file isn’t JSON, without quoting it', async () => {
    const { storage } = bucketOf({
      'dataset.json': '{"title": Wibble frobnic quux}',
      'bunny-media.json': '{}',
    });
    expect(await refusal(loadSet(PRIVATE, storage))).toContain('dataset.json');
  });

  it('is refused with each field of the wrong shape named by its place, without quoting it', async () => {
    const dataset = nonsense();
    Object.assign(dataset.stories[0], { format: 'wibble', title: ['plover'] });
    Object.assign(dataset.stories[2], { image: { file: '../quux' } });
    const message = await refusal(load(dataset));
    expect(message).toContain("stories[0].title isn't text");
    expect(message).toContain("stories[0].format isn't one of");
    expect(message).toContain("stories[2].image.file isn't");
  });

  it('is refused when a story breaks a rule, naming the story and the rule only', async () => {
    const dataset = nonsense();
    const [video, audio, written] = dataset.stories;
    video.title = 'Zxq plover nine '.repeat(20);
    video.submitter = 'seed_quux';
    audio.themes = ['wibble'];
    audio.slug = video.slug;
    written.id = 'Snarfle the grommet';
    const message = await refusal(load(dataset));
    expect(message).toContain('seed_x1: title length');
    expect(message).toContain('seed_x1: unknown submitter');
    expect(message).toContain('seed_x2: unknown theme');
    expect(message).toContain('seed_x2: duplicate slug');
    expect(message).toContain('story 3: ids start with seed_');
  });

  it('is refused when a clip’s kind in the media record isn’t its story’s format', async () => {
    const dataset = nonsense();
    dataset.stories[1].format = 'video';
    expect(await refusal(load(dataset))).toContain(
      "seed_x2: zxq-two isn't video",
    );
  });
});
