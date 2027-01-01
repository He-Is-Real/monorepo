import { createHash } from 'node:crypto';
import { LIGHTHOUSE } from './pixel-art';

/**
 * The dummy media set: ~10 synthetic clips of at most 20 s and ~6 small WebP images.
 * `src/media/generate.ts` makes the files from this list with ffmpeg; `src/media/upload.ts`
 * uploads each one once to the dev Bunny library or storage zone and records what Bunny
 * reports in `bunny-media.json`. A story points only at its own file rows, so each clip's upload
 * belongs to one story; a story that is never public and needs the same clip gets a placeholder row
 * of its own (StoryFixture.media.placeholder).
 *
 * Sizes are the files' real pixel sizes: small, so encoding and storage cost next to nothing
 * (Bunny's monthly account minimum, about £0.77, is the actual bill).
 */
export interface ClipSpec {
  kind: 'video' | 'audio';
  /** Burned into the picture (video) and the Bunny title. */
  label: string;
  /** Video only. */
  width?: number;
  height?: number;
  durationSeconds: number;
  /**
   * What its computer voice says: obviously test words, a paragraph each with a short silence
   * between them. speech.json holds what the recogniser heard (src/media/transcribe.ts), which
   * must be these words.
   */
  says: readonly string[];
  voice: Voice;
}

/**
 * An espeak-ng voice: made by rules, so it is nobody's. The settings are ones the recogniser
 * hears every word of that clip with.
 */
export interface Voice {
  name: 'en-gb' | 'en-us' | 'en-gb-x-rp' | 'en-gb-scotland';
  wordsPerMinute: number;
  /** 0 to 99. */
  pitch: number;
}

export interface ImageSpec {
  label: string;
  width: number;
  height: number;
  /** Fake GPS position written into the file's EXIF, so the location stripping check has something to catch. */
  gps?: { latitude: number; longitude: number };
  /**
   * Pixel art, a character a pixel (pixel-art.ts), instead of the test pattern. The file is it
   * enlarged by a whole number with hard edges until its longer side is at least 1,000 px, as the
   * share page does before an upload (REQ-SHR-068), and lossless.
   */
  pixelArt?: readonly string[];
}

/** At most 20 seconds per clip of this list (the private set's clips have no such limit). */
export const MAX_CLIP_SECONDS = 20;

export const CLIPS = {
  'clip-01': {
    kind: 'video',
    label: 'DEV TEST · 9:16 · #1',
    width: 360,
    height: 640,
    durationSeconds: 12,
    says: [
      'This is a test voice for the first dummy video. The picture is tall and narrow. Nothing here is a real story.',
    ],
    voice: { name: 'en-us', wordsPerMinute: 155, pitch: 50 },
  },
  'clip-02': {
    kind: 'video',
    label: 'DEV TEST · 9:19.5 · #2',
    width: 360,
    height: 780,
    durationSeconds: 10,
    says: [
      'Hello. A computer is reading these words. This dummy video is taller than most phones.',
    ],
    voice: { name: 'en-gb', wordsPerMinute: 145, pitch: 50 },
  },
  'clip-03': {
    kind: 'video',
    label: 'DEV TEST · 16:9 · #3',
    width: 640,
    height: 360,
    durationSeconds: 15,
    says: [
      'This is the second dummy video. A computer made this voice. No person said these words. They are here to test the transcript.',
    ],
    voice: { name: 'en-gb-scotland', wordsPerMinute: 160, pitch: 50 },
  },
  'clip-04': {
    kind: 'video',
    label: 'DEV TEST · 2.4:1 · #4',
    width: 768,
    height: 320,
    durationSeconds: 8,
    says: ['This is a very wide test video. The voice is made by a computer.'],
    voice: { name: 'en-gb', wordsPerMinute: 155, pitch: 35 },
  },
  'clip-05': {
    kind: 'video',
    label: 'DEV TEST · 1:1 · #5',
    width: 480,
    height: 480,
    durationSeconds: 10,
    says: [
      'This test video is a square. A computer is reading a test sentence. That is all it has to say.',
    ],
    voice: { name: 'en-gb-x-rp', wordsPerMinute: 135, pitch: 35 },
  },
  'clip-06': {
    kind: 'video',
    label: 'DEV TEST · 9:16 · #6',
    width: 360,
    height: 640,
    durationSeconds: 20,
    says: [
      'This test video has a title in other languages. The computer voice is still in English. These are only test words, and they do not mean anything. The computer will keep reading for a little longer, to fill the time.',
      'Here is the second paragraph. It starts after a short pause.',
    ],
    voice: { name: 'en-us', wordsPerMinute: 190, pitch: 35 },
  },
  'clip-07': {
    kind: 'video',
    label: 'DEV TEST · 16:9 · #7',
    width: 640,
    height: 360,
    durationSeconds: 6,
    says: ['This is a short test video. It ends very soon.'],
    voice: { name: 'en-gb-x-rp', wordsPerMinute: 140, pitch: 42 },
  },
  'clip-08': {
    kind: 'audio',
    label: 'DEV TEST · audio · #8',
    durationSeconds: 12,
    says: [
      'This is a test recording with sound only. There is no picture to watch. A computer is reading a test sentence to check the player.',
    ],
    voice: { name: 'en-gb-x-rp', wordsPerMinute: 140, pitch: 42 },
  },
  'clip-09': {
    kind: 'audio',
    label: 'DEV TEST · audio · #9',
    durationSeconds: 15,
    says: [
      'Hello from another test recording. This dummy story has no written text. The transcript is the only way to read it. The computer is happy to help.',
    ],
    voice: { name: 'en-gb-scotland', wordsPerMinute: 170, pitch: 35 },
  },
  'clip-10': {
    kind: 'audio',
    label: 'DEV TEST · audio, long · #10',
    durationSeconds: 20,
    says: [
      'This is a long test recording with sound only. A computer is reading these words. There is no picture to watch. These are only test words, and they do not mean anything. The computer will keep reading for a little longer, to fill the time.',
      'Here is the second paragraph. It is the end of the test recording.',
    ],
    voice: { name: 'en-gb-x-rp', wordsPerMinute: 175, pitch: 50 },
  },
  'clip-11': {
    kind: 'video',
    label: 'DEV TEST · 16:9 · #11',
    width: 640,
    height: 360,
    durationSeconds: 6,
    says: ['Hello. These are test captions. A computer is reading them.'],
    voice: { name: 'en-us', wordsPerMinute: 160, pitch: 50 },
  },
} as const satisfies Record<string, ClipSpec>;

export const IMAGES = {
  'image-01': {
    label: 'DEV TEST · portrait 3:4',
    width: 1200,
    height: 1600,
    gps: { latitude: 51.4769, longitude: -0.0005 },
  },
  'image-02': {
    label: 'DEV TEST · landscape 3:2',
    width: 1600,
    height: 1066,
    gps: { latitude: 55.9486, longitude: -3.1999 },
  },
  'image-03': {
    label: 'DEV TEST · square',
    width: 1200,
    height: 1200,
    gps: { latitude: 53.4084, longitude: -2.9916 },
  },
  'image-04': {
    label: 'DEV TEST · panorama 2.5:1',
    width: 1600,
    height: 640,
    gps: { latitude: 51.4545, longitude: -2.5879 },
  },
  'image-05': {
    label: 'DEV TEST · portrait 4:5',
    width: 1080,
    height: 1350,
    gps: { latitude: 52.2053, longitude: 0.1218 },
  },
  // 40 x 30 pixels, 25 times.
  'image-06': {
    label: 'DEV TEST · pixel art 4:3',
    width: 1000,
    height: 750,
    pixelArt: LIGHTHOUSE,
  },
} as const satisfies Record<string, ImageSpec>;

/**
 * Part of every clip's title at Bunny. Change it when the clips' files change: upload.ts then puts
 * the new ones beside the old, which the deployed site plays until the new record is live.
 */
export const CLIPS_REVISION = 'r2';

export type ClipId = keyof typeof CLIPS;
export type ImageId = keyof typeof IMAGES;

/**
 * Where a developer uploads an image once (upload.ts), found again by name. No story shows it from
 * here: each reset copies it to {@link storyPicturePath}.
 */
export const imagePath = (id: string) => `dev-seed/${id}.webp`;

/**
 * Where a story's picture is: a path like a real upload's, which the picture check at approval and
 * the database ask for (`stories/<story id>/<32 hex>.webp`). The same on every reset.
 */
export const storyPicturePath = (storyId: string, id: string) =>
  `stories/${storyId}/${createHash('sha256').update(id).digest('hex').slice(0, 32)}.webp`;

/** What `upload.ts` recorded for a clip: Bunny's video id and its encode results. */
export interface UploadedClip {
  kind: ClipSpec['kind'];
  /** Bunny's video id (GUID), stored as the story's media[*].bunnyVideoId. */
  videoId: string;
  /** `<videoId>/<thumbnail file>` on the Stream CDN. Audio: the site's default audio thumbnail. */
  thumbnailPath?: string;
  /** A video's encoded size; an audio clip's thumbnail's size (Joel, 2026-10-24). */
  width?: number;
  height?: number;
  durationSeconds: number;
}

/** What `upload.ts` recorded for an image. */
export interface UploadedImage {
  path: string;
  width: number;
  height: number;
}

/**
 * speech.json: each clip's transcript and captions, as the transcript step would store them
 * (REQ-TRN-007, REQ-TRN-013). Written by src/media/transcribe.ts from the clip's own file.
 */
export interface Speech {
  transcript: { startMs: number; text: string }[];
  captions: { language: string; vtt: string };
}

/**
 * bunny-media.json, by clip and image id: written by upload.ts and committed for the repository's
 * set, written by upload-private.ts for the private one. Read by the seed. Never holds a key.
 */
export interface BunnyMedia {
  /** The dev Stream library the clips were uploaded to. */
  libraryId?: string;
  clips: Partial<Record<string, UploadedClip>>;
  images: Partial<Record<string, UploadedImage>>;
}

/**
 * The site's default audio thumbnail (apps/dev-seed/media/default-audio-thumbnail.jpg): its real
 * pixel size is an audio story's width and height when the person has no picture of their own.
 */
export const DEFAULT_AUDIO_THUMBNAIL = { width: 1280, height: 720 } as const;
