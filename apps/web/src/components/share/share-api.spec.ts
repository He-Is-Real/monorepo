import { type ApiUser, ApiUserUnavailable } from '@/lib/api-user';
import { type MyStory, shareApi } from './share-api';

const story = (id: string, submittedAt: string | null): MyStory => ({
  id,
  version: 1,
  status: 'editing',
  title: id,
  description: '',
  body: null,
  bylineName: null,
  primaryFormat: 'written',
  media: [],
  image: null,
  themes: [],
  submittedAt,
  updatedAt: '2026-11-12T00:00:00Z',
});

/** api-user's GET /v1/account/stories?status=editing, one fixed page per cursor. */
function pagedApi(
  pages: Record<string, { data: MyStory[]; next: string | null }>,
) {
  const paths: string[] = [];
  const api: ApiUser = {
    get: async <T>(path: string) => {
      paths.push(path);
      const cursor = new URL(path, 'http://x').searchParams.get('cursor') ?? '';
      const page = pages[cursor];
      return {
        status: 200,
        data: { data: page.data, nextCursor: page.next } as T,
        etag: null,
        location: null,
        reference: '',
      };
    },
    command: () => Promise.reject(new Error('not used')),
  };
  return { api, paths };
}

describe('Share’s draft list', () => {
  it('finds drafts past the first page of stories being edited', async () => {
    const sentBack = Array.from({ length: 50 }, (_, i) =>
      story(`sent_${i}`, '2026-11-01T00:00:00Z'),
    );
    const { api, paths } = pagedApi({
      '': {
        data: [story('draft_a', null), ...sentBack.slice(0, 49)],
        next: 'c1',
      },
      c1: { data: [sentBack[49], story('draft_b', null)], next: 'c 2' },
      'c 2': { data: [story('draft_c', null)], next: null },
    });
    const drafts = await shareApi(api).openDrafts();
    expect(drafts.map((s) => s.id)).toEqual(['draft_a', 'draft_b', 'draft_c']);
    expect(paths).toEqual([
      '/v1/account/stories?status=editing&limit=50',
      '/v1/account/stories?status=editing&limit=50&cursor=c1',
      '/v1/account/stories?status=editing&limit=50&cursor=c%202',
    ]);
  });
});

/** One answer, with 200, to every read. */
const answering = (data: unknown): ApiUser => ({
  get: async <T>() => ({
    status: 200,
    data: data as T,
    etag: null,
    location: null,
    reference: '',
  }),
  command: () => Promise.reject(new Error('not used')),
});

// Words kept in the tab go or are replaced by what a read of their story says (submitted, changed
// elsewhere), so an answer that isn't that story must never count as one.
describe('Reading one story', () => {
  const good = story('story_1', null);
  const without = (key: keyof MyStory) => {
    const rest: Partial<MyStory> = { ...good };
    delete rest[key];
    return rest;
  };

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a list', [good]],
    ['other JSON', { ok: true }],
    ['a page of stories', { data: [good], nextCursor: null }],
    ['another story', { ...good, id: 'story_2' }],
    ['a status we don’t know', { ...good, status: 'archived' }],
    ['no status', without('status')],
    ['no version', without('version')],
    ['a version that isn’t one', { ...good, version: 0 }],
    ['no title', without('title')],
    ['no text', without('body')],
    ['text that isn’t text', { ...good, body: 5 }],
    ['no description', without('description')],
    ['no first name', without('bylineName')],
    ['no format', without('primaryFormat')],
    ['no themes', without('themes')],
    ['themes without ids', { ...good, themes: [{}] }],
    ['a picture without its path', { ...good, image: { url: null } }],
  ])(
    'counts an answer with %s as no usable answer (REQ-SHR-034, REQ-SAV-008)',
    async (_, answer) => {
      await expect(
        shareApi(answering(answer)).story('story_1'),
      ).rejects.toBeInstanceOf(ApiUserUnavailable);
    },
  );

  it.each([
    ['as it is', good],
    ['every status', { ...good, status: 'rejected' }],
    ['fields a newer API adds', { ...good, mood: 'glad', media: [{ new: 1 }] }],
    ['parts the contract lets it leave out', without('image')],
    [
      'a picture with its path',
      {
        ...good,
        image: { url: null, width: 1, height: 1, path: 'a', uploaded: true },
      },
    ],
  ])('takes a story with %s (REQ-SHR-034)', async (_, answer) => {
    await expect(shareApi(answering(answer)).story('story_1')).resolves.toBe(
      answer,
    );
  });
});

// Kept words also go when a save or a submit succeeds, so only a result for that story counts.
describe('Saving and submitting a story', () => {
  const commanding = (data: unknown): ApiUser => ({
    get: () => Promise.reject(new Error('not used')),
    command: async <T>() => ({
      status: 200,
      data: data as T,
      etag: null,
      location: null,
      reference: '',
    }),
  });
  const save = (data: unknown) =>
    shareApi(commanding(data)).edit('story_1', 1, { title: 'New' });
  const submit = (data: unknown) =>
    shareApi(commanding(data)).submit('story_1', 1, 'key');

  describe.each([
    ['save', save],
    ['submit', submit],
  ])('%s', (_, send) => {
    it.each([
      ['nothing', undefined],
      ['another story', { id: 'story_2', version: 2 }],
      ['no version', { id: 'story_1' }],
      ['version 0', { id: 'story_1', version: 0 }],
      ['a version below 0', { id: 'story_1', version: -1 }],
    ])(
      'counts an answer with %s as no usable answer (REQ-SHR-034, REQ-SAV-008)',
      async (_, answer) => {
        await expect(send(answer)).rejects.toBeInstanceOf(ApiUserUnavailable);
      },
    );

    it('takes the story’s own result (REQ-SHR-034)', async () => {
      await expect(send({ id: 'story_1', version: 2 })).resolves.toEqual({
        id: 'story_1',
        version: 2,
      });
    });
  });
});
