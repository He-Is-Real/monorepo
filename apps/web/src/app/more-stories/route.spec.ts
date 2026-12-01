/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { browseStories } from '@/lib/browse';
import { StoriesUnavailableError } from '@/lib/public-stories';
import { GET } from './route';

jest.mock('@/lib/browse', () => ({
  ...jest.requireActual('@/lib/browse'),
  browseStories: jest.fn(),
}));
const browse = browseStories as jest.Mock;

const get = (query: string) =>
  GET(new NextRequest(`http://localhost/more-stories?${query}`));

describe('GET /more-stories (the browse page’s next page, server-side, D32)', () => {
  beforeEach(() => browse.mockReset());

  it.each(['', 'cursor=', `cursor=${'x'.repeat(301)}`])(
    'refuses %p without calling the API',
    async (query) => {
      expect((await get(query)).status).toBe(400);
      expect(browse).not.toHaveBeenCalled();
    },
  );

  it('passes only the cleaned filters and the cursor to the API', async () => {
    browse.mockResolvedValue({ data: [], nextCursor: null });
    const res = await get('theme=hope&format=bogus&sort=latest&cursor=c1&x=1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], nextCursor: null });
    expect(browse).toHaveBeenCalledWith(
      {
        q: undefined,
        themes: ['hope'],
        format: undefined,
        sort: 'latest',
        limit: 15,
        cursor: 'c1',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('answers 503 when the API gives no page', async () => {
    browse.mockRejectedValue(new StoriesUnavailableError('down'));
    expect((await get('cursor=c1')).status).toBe(503);
  });
});
