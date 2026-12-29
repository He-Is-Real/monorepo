import type { SubmissionLimits } from './share-api';

/**
 * The video and audio files a story takes (upload-panel.tsx): their types, and their sizes and
 * lengths in words. A file is checked against them before anything is asked for.
 */

export type UploadFormat = 'video' | 'audio';

export const ACCEPT: Record<UploadFormat, string> = {
  video: 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm',
  audio:
    'audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/wave,.mp3,.m4a,.wav',
};
/** The types api-user accepts, by MIME type or, when the browser gives none, extension. */
const TYPES: Record<UploadFormat, Record<string, string>> = {
  video: {
    'video/mp4': 'video/mp4',
    'video/quicktime': 'video/quicktime',
    'video/webm': 'video/webm',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
  },
  audio: {
    'audio/mpeg': 'audio/mpeg',
    'audio/mp4': 'audio/mp4',
    'audio/x-m4a': 'audio/x-m4a',
    'audio/wav': 'audio/wav',
    'audio/x-wav': 'audio/x-wav',
    'audio/wave': 'audio/wave',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
  },
};
const KINDS: Record<UploadFormat, string> = {
  video: 'MP4, MOV or WebM',
  audio: 'MP3, M4A or WAV',
};

export function formatBytes(n: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : Number(v.toFixed(v < 10 ? 1 : 0))} ${units[i]}`;
}

export function formatMinutes(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s} seconds`;
  return s
    ? `${m} minutes ${s} seconds`
    : m === 1
      ? '1 minute'
      : `${m} minutes`;
}

/** One file's types, size and length for the format: "MP4, MOV or WebM, up to 4 GB and 15 minutes." */
export function fileLimits(
  limits: SubmissionLimits['uploads'],
  format: UploadFormat,
): string {
  const bytes =
    format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
  return `${KINDS[format]}, up to ${formatBytes(bytes)} and ${formatMinutes(limits.maxDurationSeconds)}.`;
}

/** The content type api-user accepts for this file, or undefined if it's not one of them. */
export function contentTypeOf(
  file: { name: string; type: string },
  format: UploadFormat,
): string | undefined {
  const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0].toLowerCase() ?? '';
  return TYPES[format][file.type] ?? TYPES[format][ext];
}

/** Why a sent story's file couldn't be used (the contract's `unusableReason`); null: none given. */
export type UnusableReason = 'unreadable' | 'too_big' | 'too_long' | null;

/** The limits a file is judged by; a page that hasn't got them leaves them out. */
export type FileLimits = Pick<
  SubmissionLimits['uploads'],
  'videoMaxBytes' | 'audioMaxBytes' | 'maxDurationSeconds'
>;

/**
 * What the owner of a story is told when its file couldn't be used: why, and how to fix it (RM3,
 * Joel, 2026-12-29), with the limit in force for them when the page knows it.
 */
export function unusableWords(
  story: {
    unusableFile?: 'recording' | 'picture' | null;
    unusableReason?: UnusableReason;
  },
  format: UploadFormat,
  limits?: FileLimits | null,
): string {
  // Joel, 2026-11-14: the recording again, a picture if they like.
  if (story.unusableFile === 'picture')
    return 'We couldn’t use your picture. Please upload your recording again, and a picture if you like.';
  const audio = format === 'audio';
  const what = audio ? 'recording' : 'video';
  switch (story.unusableReason) {
    case 'too_long': {
      const most = limits
        ? ` to ${formatMinutes(limits.maxDurationSeconds)} or less`
        : '';
      return `Your ${what} is longer than we can take. Trim it${most}, then upload it again.`;
    }
    case 'too_big': {
      const most = limits
        ? `${formatBytes(audio ? limits.audioMaxBytes : limits.videoMaxBytes)} or less`
        : 'smaller';
      return `Your ${what} is bigger than we can take. Make it ${most}, for example by exporting it ${audio ? 'as an MP3' : 'at 1080p'}, then upload it again.`;
    }
    default:
      return `We couldn’t read your ${what} file. Please try uploading it again. If that doesn’t work, export it as an ${audio ? 'MP3' : 'MP4'} and upload that.`;
  }
}

/** The refusal of a file that isn't all there (`looksIncomplete`). */
export const INCOMPLETE_FILE =
  'This file looks incomplete. If it’s stored in the cloud, download it to your device first, or choose another file.';

/**
 * The chosen file's content type, or a plain reason it can't be uploaded: not a type we take, or
 * over the largest file. (Its length is checked once the browser has read it.)
 */
export function checkFile(
  file: File,
  format: UploadFormat,
  maxBytes: number,
): { contentType: string } | { problem: string } {
  const contentType = contentTypeOf(file, format);
  if (!contentType) {
    return {
      problem: `That kind of file can’t be uploaded. Choose an ${KINDS[format]} file.`,
    };
  }
  if (file.size > maxBytes) {
    return {
      problem: `That file is ${formatBytes(file.size)}. The most you can upload is ${formatBytes(maxBytes)}: please choose a smaller one.`,
    };
  }
  return { contentType };
}
