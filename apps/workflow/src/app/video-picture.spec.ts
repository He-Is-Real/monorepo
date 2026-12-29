import { BUNNY_PICTURE_LINK_SECONDS } from './bunny';
import { PICTURE_BUDGET_MS, showPicture } from './video-picture';

const VIDEO = '0f0e0d0c-0b0a-4908-8706-000000000001';

describe('the time Bunny gets for a video’s picture', () => {
  it('a call Bunny doesn’t answer is given up on and cut off, as the job’s failure (RE-4)', async () => {
    let cut: AbortSignal | undefined;
    const bunny = {
      thumbnailName: async () => 'thumbnail.jpg',
      setPicture: (_: string, __: string | null, signal?: AbortSignal) => {
        cut = signal;
        return new Promise<void>(() => undefined);
      },
    };
    await expect(
      showPicture(bunny, VIDEO, { wanted: 'stories/a/b.webp' }, 5),
    ).rejects.toMatchObject({ code: 'bunny_unreachable' });
    expect(cut?.aborted).toBe(true);
  });

  it('is longer than Bunny’s link to the picture lasts, so a call given up on can’t fetch it later (RE-4)', () => {
    // The signer rounds up to the second.
    expect((BUNNY_PICTURE_LINK_SECONDS + 1) * 1000).toBeLessThan(
      PICTURE_BUDGET_MS,
    );
  });
});
