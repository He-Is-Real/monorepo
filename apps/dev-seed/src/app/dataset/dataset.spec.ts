import { type ClipId, CLIPS, IMAGES, type ImageId } from '../media';
import { DATASET } from './index';

// The dummy dataset goes onto dev: everything in it must read as test content.
describe('the D47 dummy dataset', () => {
  const published = DATASET.stories.filter((s) => s.status === 'approved');

  it('is obviously test content', () => {
    for (const s of DATASET.stories) {
      const text = `${s.title} ${s.body ?? ''} ${s.bylineName ?? ''}`;
      expect(text).toMatch(/test|dummy|Test|Dummy|Δοκιμαστική/);
    }
  });

  it('says it is on purpose wherever the player has no video to show', () => {
    const silent = DATASET.stories
      .filter((s) => s.media?.placeholder && s.media.processing === 'ready')
      .filter((s) => !/no video on purpose/.test(s.title))
      .map((s) => s.slug);
    expect(silent).toEqual([]);
  });

  it('gives every published video and audio story a transcript and captions', () => {
    const silent = published
      .filter((s) => s.format !== 'written')
      .filter((s) => !s.media?.transcript?.length || !s.media.captions)
      .map((s) => s.slug);
    expect(silent).toEqual([]);
  });

  it('has transcripts that say what their clip says, within its length', () => {
    const words = (text: string) =>
      text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const s of DATASET.stories) {
      if (!s.media?.transcript) continue;
      const clip = CLIPS[s.media.clip as ClipId];
      const { transcript } = s.media;
      expect(
        transcript.flatMap((p) => words(p.text)),
        s.slug,
      ).toEqual(clip.says.flatMap(words));
      expect(transcript.at(-1)?.startMs).toBeLessThan(
        clip.durationSeconds * 1000,
      );
      // Obviously a test, whoever reads or hears it.
      expect(clip.says.join(' '), s.slug).toMatch(/test|dummy/i);
    }
  });

  it('has a published written story with pixel art, enlarged as the share page would (REQ-SHR-068)', () => {
    const art = published.flatMap((s) => {
      const image = s.image && IMAGES[s.image.file as ImageId];
      return s.format === 'written' && image && 'pixelArt' in image
        ? [image]
        : [];
    });
    expect(art).toHaveLength(1);
    const [{ width, height, pixelArt }] = art;
    const native = { width: pixelArt[0].length, height: pixelArt.length };
    const times = Math.ceil(1000 / Math.max(native.width, native.height));
    expect(times).toBeGreaterThan(1);
    expect({ width, height }).toEqual({
      width: native.width * times,
      height: native.height * times,
    });
  });
});
