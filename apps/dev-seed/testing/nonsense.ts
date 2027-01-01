import type { Dataset } from '../src/app/dataset/types';
import type { BunnyMedia } from '../src/app/media';

/**
 * A tiny set in the private set's shape, for its tests: nonsense words only. Never a realistic story,
 * and nothing from the private set, which stays out of this public repository.
 */
export const nonsense = (): Dataset => ({
  people: ['seed_blim'],
  moderator: 'seed_plover',
  categories: [],
  themes: [
    {
      key: 'frob',
      id: '01JBTESTTHEME0000000000001',
      name: 'Frob',
      category: 'other',
    },
  ],
  stories: [
    {
      id: 'seed_x1',
      slug: 'zxq-plover-nine',
      title: 'Zxq plover nine',
      submitter: 'seed_blim',
      format: 'video',
      themes: ['frob'],
      media: {
        clip: 'zxq-one',
        processing: 'ready',
        transcript: [{ startMs: 0, text: 'Wibble frobnic quux.' }],
        captions: { language: 'en', vtt: 'WEBVTT\n\nWibble frobnic quux.' },
      },
      status: 'approved',
      reviews: [{ decision: 'approve' }],
      publishedDaysAgo: 1,
    },
    {
      id: 'seed_x2',
      slug: 'zxq-plover-ten',
      title: 'Zxq plover ten',
      submitter: 'seed_blim',
      format: 'audio',
      themes: ['frob'],
      media: { clip: 'zxq-two', processing: 'ready' },
      status: 'pending',
    },
    {
      id: 'seed_x3',
      slug: 'zxq-plover-eleven',
      title: 'Zxq plover eleven',
      body: 'Wibble frobnic quux. '.repeat(12),
      submitter: 'seed_blim',
      format: 'written',
      themes: ['frob'],
      image: { file: 'zxq-picture', processing: 'ready' },
      status: 'rejected',
      reviews: [{ decision: 'reject', feedback: 'Snarfle the grommet.' }],
    },
  ],
  testAccounts: [],
  newcomerAccounts: [],
});

/** Words of the set that no log line, error or printed line may hold. */
export const NONSENSE_WORDS =
  /plover|wibble|frobnic|quux|snarfle|grommet|WEBVTT/i;

export const nonsenseMedia = (): BunnyMedia => ({
  libraryId: '123',
  clips: {
    'zxq-one': {
      kind: 'video',
      videoId: 'video-1',
      thumbnailPath: 'video-1/thumbnail.jpg',
      width: 720,
      height: 1280,
      durationSeconds: 245,
    },
    'zxq-two': {
      kind: 'audio',
      videoId: 'video-2',
      thumbnailPath: 'video-2/thumbnail_a.jpg',
      width: 1280,
      height: 720,
      durationSeconds: 301,
    },
  },
  images: {
    'zxq-picture': {
      path: 'dev-seed-private/zxq-picture.webp',
      width: 800,
      height: 600,
    },
  },
});
