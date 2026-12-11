import { BadRequestException } from '@nestjs/common';
import { STORY_IMAGE_PATH } from '@heisreal/story-cards';

/**
 * RequestUpload's body, read and checked against the limits before anything is written (the
 * database checks them again): its shape here, and the person's limits through
 * {@link checkMediaFile} and {@link checkImage}.
 */

export interface UploadRequest {
  format: 'video' | 'audio' | 'image';
  contentType: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  resume: boolean;
  /** Images: the real pixel size. */
  width?: number;
  height?: number;
  /**
   * Images: the path of the picture the person's page showed when they chose theirs (null: none).
   * The grant is refused (`409 image_changed`) if the story has another one by then (Codex #140 r3).
   */
  expectedImage?: string | null;
}

/**
 * An image's pixel bounds, as the database's fn::upload::image_limits: the browser sends at most
 * 2048 px on the longer side, so the largest only stops what no browser of ours sends. There is no
 * smallest size beyond 1 px (Joel 2026-11-21, thumbnail crop: pixel art is welcome; the
 * browser enlarges small pictures with hard edges before upload). Its file's size is the admin's
 * setting, `imageMaxBytes` (Joel, 2026-11-20), read for each request and send.
 */
export const IMAGE_LIMITS = {
  minSide: 1,
  maxSide: 4096,
};

/**
 * Video MP4/MOV/WebM, audio MP3/M4A/WAV (browsers name some of them two ways) and Ogg (BR2: what
 * Firefox records in the share page's recorder); images WebP.
 */
export const CONTENT_TYPES: Record<UploadRequest['format'], readonly string[]> =
  {
    image: ['image/webp'],
    video: ['video/mp4', 'video/quicktime', 'video/webm'],
    audio: [
      'audio/mpeg',
      'audio/mp4',
      'audio/x-m4a',
      'audio/wav',
      'audio/x-wav',
      'audio/wave',
      'audio/ogg',
    ],
  };

/** What a format's content type must be, in the person's words. */
const contentTypeName = (format: unknown) =>
  format === 'image'
    ? 'a WebP image'
    : format === 'audio'
      ? 'an MP3, M4A, WAV or Ogg file'
      : 'an MP4, MOV or WebM file';

const IMAGE_FIELDS = [
  'format',
  'contentType',
  'fileSizeBytes',
  'width',
  'height',
  'expectedImage',
];
const MEDIA_FIELDS = [
  'format',
  'contentType',
  'fileSizeBytes',
  'durationSeconds',
  'resume',
];

/** fn::limits::effective's upload half. */
export interface UploadLimits {
  videoMaxBytes: number;
  audioMaxBytes: number;
  mediaMaxSeconds: number;
}

interface FieldError {
  pointer: string;
  message: string;
}

export function invalid(
  errors: FieldError[],
  message = 'The upload isn’t valid',
): never {
  throw new BadRequestException({ code: 'validation_failed', message, errors });
}

/**
 * An image's path as api-user names it, `stories/<story id>/<32 hex>.webp`: the same rule the
 * database holds every story's `image.path` to (fn::media::own_image), so a path read from a story
 * is always in that story's own folder, and the signer and erasure's deleter can rely on it.
 */
const IMAGE_PATH = STORY_IMAGE_PATH;

const posInt = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

export function parseUploadRequest(body: unknown): UploadRequest {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    invalid([{ pointer: '', message: 'a JSON object' }]);
  }
  const b = body as Record<string, unknown>;
  const image = b['format'] === 'image';
  const errors: FieldError[] = [
    ...unknownFields(b, image ? IMAGE_FIELDS : MEDIA_FIELDS),
    ...formatErrors(b),
    ...(image ? imageFieldErrors(b) : []),
    ...fileErrors(b),
  ];
  if (errors.length) invalid(errors);
  return {
    format: b['format'] as UploadRequest['format'],
    contentType: b['contentType'] as string,
    fileSizeBytes: b['fileSizeBytes'] as number,
    durationSeconds: b['durationSeconds'] as number | undefined,
    resume: b['resume'] === true,
    ...(image
      ? {
          width: b['width'] as number,
          height: b['height'] as number,
          expectedImage: b['expectedImage'] as string | null,
        }
      : {}),
  };
}

function unknownFields(
  b: Record<string, unknown>,
  known: string[],
): FieldError[] {
  return Object.keys(b)
    .filter((k) => !known.includes(k))
    .map((k) => ({ pointer: `/${k}`, message: 'unknown field' }));
}

/** The format, and a content type of that format. */
function formatErrors(b: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  if (!['video', 'audio', 'image'].includes(b['format'] as string)) {
    errors.push({ pointer: '/format', message: 'video, audio or image' });
  }
  const format = b['format'] as UploadRequest['format'];
  if (
    typeof b['contentType'] !== 'string' ||
    (CONTENT_TYPES[format] && !CONTENT_TYPES[format].includes(b['contentType']))
  ) {
    errors.push({
      pointer: '/contentType',
      message: contentTypeName(format),
    });
  }
  return errors;
}

/** An image's pixel size and the picture the person's page showed. */
function imageFieldErrors(b: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  for (const side of ['width', 'height']) {
    if (!posInt(b[side])) {
      errors.push({
        pointer: `/${side}`,
        message: 'whole pixels, at least 1',
      });
    }
  }
  const expected = b['expectedImage'];
  if (
    expected !== null &&
    !(typeof expected === 'string' && IMAGE_PATH.test(expected))
  ) {
    errors.push({
      pointer: '/expectedImage',
      message: 'the path of the story’s picture as you were shown it, or null',
    });
  }
  return errors;
}

/** The file's declared size and length, and whether it's a resume. */
function fileErrors(b: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  if (!posInt(b['fileSizeBytes'])) {
    errors.push({
      pointer: '/fileSizeBytes',
      message: 'the file’s size in bytes',
    });
  }
  if (b['durationSeconds'] !== undefined && !posInt(b['durationSeconds'])) {
    errors.push({
      pointer: '/durationSeconds',
      message: 'whole seconds, at least 1',
    });
  }
  if (b['resume'] !== undefined && typeof b['resume'] !== 'boolean') {
    errors.push({ pointer: '/resume', message: 'true or false' });
  }
  return errors;
}

/** A video or audio file within the person's limits in force now. */
export function checkMediaFile(input: UploadRequest, limits: UploadLimits) {
  const maxBytes =
    input.format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
  const errors: FieldError[] = [];
  if (input.fileSizeBytes > maxBytes) {
    errors.push({
      pointer: '/fileSizeBytes',
      message: `at most ${maxBytes} bytes`,
    });
  }
  if (
    input.durationSeconds !== undefined &&
    input.durationSeconds > limits.mediaMaxSeconds
  ) {
    errors.push({
      pointer: '/durationSeconds',
      message: `at most ${limits.mediaMaxSeconds} seconds`,
    });
  }
  if (errors.length) invalid(errors, 'The file is over the limits');
}

/**
 * An image's checks before anything is written (the database checks them again): a written
 * story's image, an audio story's picture or a video's own thumbnail (Joel, 2026-10-30), within
 * the admin's size limit (`maxBytes`) and the fixed pixel bounds, 1:3..3:1. Its description is
 * never required (Joel, 2026-10-30).
 */
export function checkImage(input: UploadRequest, maxBytes: number) {
  const errors: FieldError[] = [];
  const { width = 0, height = 0 } = input;
  if (input.fileSizeBytes > maxBytes) {
    errors.push({
      pointer: '/fileSizeBytes',
      message: `at most ${maxBytes} bytes`,
    });
  }
  for (const [side, px] of [
    ['width', width],
    ['height', height],
  ] as const) {
    if (px < IMAGE_LIMITS.minSide || px > IMAGE_LIMITS.maxSide) {
      errors.push({
        pointer: `/${side}`,
        message: `${IMAGE_LIMITS.minSide} to ${IMAGE_LIMITS.maxSide} pixels`,
      });
    }
  }
  if (height > width * 3 || width > height * 3) {
    errors.push({
      pointer: '/width',
      message: 'no wider than 3:1 and no taller than 1:3',
    });
  }
  if (errors.length) invalid(errors, 'The picture can’t be used');
}
