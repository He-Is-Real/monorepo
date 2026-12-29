import { BunnyLibrary } from './bunny';
import { PICTURE_BUDGET_MS, showPicture } from './video-picture';

const VIDEO = '0f0e0d0c-0b0a-4908-8706-000000000001';
const PICTURE = `stories/a/${'0'.repeat(32)}.webp`;

describe('the time Bunny gets for a video’s picture', () => {
  it('a call Bunny doesn’t answer is given up on and cut off, as the job’s failure (RE-4)', async () => {
    let cut: AbortSignal | undefined;
    const bunny = {
      thumbnailName: async () => 'thumbnail.jpg',
      setPicture: (
        _: string,
        __: string | null,
        ___: number,
        signal?: AbortSignal,
      ) => {
        cut = signal;
        return new Promise<void>(() => undefined);
      },
    };
    await expect(
      showPicture(bunny, VIDEO, { wanted: 'stories/a/b.webp' }, 5),
    ).rejects.toMatchObject({ code: 'bunny_unreachable' });
    expect(cut?.aborted).toBe(true);
  });

  /** Bunny, whose first read takes `firstReadMs`; `ends`: when the link it was given does. */
  const slowBunny = (firstReadMs: number) => {
    const seen: { ends?: number } = {};
    const bunny = new BunnyLibrary(
      {
        libraryId: '424242',
        imagesCdnHost: 'images.example.b-cdn.net',
        soundCdnHost: 'sound.example.b-cdn.net',
        libraryKey: async () => 'library-key',
        imagesTokenKey: async () => 'images-key',
        soundTokenKey: async () => 'sound-key',
      },
      async (input) => {
        const link = new URL(String(input)).searchParams.get('thumbnailUrl');
        if (link) {
          seen.ends = Number(new URL(link).searchParams.get('expires')) * 1000;
          return Response.json({});
        }
        if (!seen.ends) vi.setSystemTime(Date.now() + firstReadMs);
        return Response.json({
          thumbnailFileName: seen.ends ? 'thumbnail_2.jpg' : 'thumbnail.jpg',
        });
      },
    );
    return { bunny, seen };
  };

  describe('and its link to the picture', () => {
    const begun = Date.parse('2026-12-01T10:00:00.400Z');
    beforeEach(() => vi.useFakeTimers({ now: begun }));
    afterEach(() => vi.useRealTimers());

    it.each([0, 3_000, 12_000])(
      'the link ends before the writer gives up, after a first read of %i ms, so a call given up on can’t fetch it later (RE-4)',
      async (firstReadMs) => {
        const { bunny, seen } = slowBunny(firstReadMs);
        await showPicture(bunny, VIDEO, { wanted: PICTURE });
        expect(seen.ends).toBeGreaterThan(Date.now());
        expect(seen.ends).toBeLessThanOrEqual(begun + PICTURE_BUDGET_MS);
      },
    );

    it('with no time left for a link, Bunny isn’t asked to show the picture (RE-4)', async () => {
      const { bunny, seen } = slowBunny(PICTURE_BUDGET_MS - 900);
      await expect(
        showPicture(bunny, VIDEO, { wanted: PICTURE }),
      ).rejects.toMatchObject({ code: 'bunny_unreachable' });
      expect(seen.ends).toBeUndefined();
    });
  });
});
