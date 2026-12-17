import type { Surreal } from 'surrealdb';
import type { Reviewed } from './decisions';
import { HeldRefusal, StoryMedia } from './story-media';

const reviewed: Reviewed = {
  entry: 'e',
  media: 'video-1',
  image: 'stories/s/p.webp',
  mediaHash: null,
  imageHash: null,
};
const video = { id: 'video-1', ownPicture: true };
/** Bunny Stream and the images zone both off (no key). */
const off = new StoryMedia(null, null, 1000, 1000, null, {} as Surreal);

describe('files that can’t be checked because Bunny is off here', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['a video', { at: 'now', media: video, image: null }],
    ['a picture', { at: 'now', media: null, image: reviewed.image }],
  ])(
    'a deployed service refuses to approve %s; a local run skips the check (REQ-MOD-097, REQ-MOD-158)',
    async (_, files) => {
      const look = () =>
        off.refusal(files, {
          ...reviewed,
          media: files.media?.id ?? null,
          image: files.image,
        });
      vi.stubEnv('K_SERVICE', '');
      expect(await look()).toBeUndefined();
      vi.stubEnv('K_SERVICE', 'api-admin');
      const refused = await look();
      expect(refused).toBeInstanceOf(HeldRefusal);
      expect(() => refused?.raise()).toThrow(
        expect.objectContaining({ status: 502 }),
      );
    },
  );
});
