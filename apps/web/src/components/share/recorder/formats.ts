import type { UploadFormat } from '../media-file';

/**
 * What the recorder records in this browser (BR2, BR7), found by asking the browser
 * (`MediaRecorder.isTypeSupported`), never by its name: MP4 where it can (Chrome, Edge, Safari),
 * else WebM video or Ogg audio (Firefox). Each is a type api-user takes for the story's kind. A
 * browser that records none of them (no MediaRecorder, or WebM audio only) gets the camera app and
 * "Choose a file" instead (BR13).
 */
export interface RecordingFormat {
  /** What MediaRecorder is asked to record. */
  mimeType: string;
  /** What the upload request names (the type without its codecs). */
  contentType: string;
  /** The recorded file's name ends in this. */
  extension: string;
}

const mp4 = { contentType: 'video/mp4', extension: 'mp4' };
const webm = { contentType: 'video/webm', extension: 'webm' };
const m4a = { contentType: 'audio/mp4', extension: 'm4a' };
const ogg = { contentType: 'audio/ogg', extension: 'ogg' };

/** First choice first: AAC sound in MP4 where the browser names it, then its own default. */
const FORMATS: Record<UploadFormat, RecordingFormat[]> = {
  video: [
    { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ...mp4 },
    { mimeType: 'video/mp4', ...mp4 },
    { mimeType: 'video/webm;codecs=vp9,opus', ...webm },
    { mimeType: 'video/webm', ...webm },
  ],
  // Never WebM audio: Bunny reports its length as 1 second (BR2).
  audio: [
    { mimeType: 'audio/mp4;codecs=mp4a.40.2', ...m4a },
    { mimeType: 'audio/mp4', ...m4a },
    { mimeType: 'audio/ogg;codecs=opus', ...ogg },
    { mimeType: 'audio/ogg', ...ogg },
  ],
};

/** BR7: 1080p at 8 Mbps; sound at 128 kbps. */
export const VIDEO_BITS_PER_SECOND = 8_000_000;
export const AUDIO_BITS_PER_SECOND = 128_000;

/** The format this browser records the story's kind in, or null when it can't record one we take. */
export function recordingFormat(kind: UploadFormat): RecordingFormat | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined')
    return null;
  if (!navigator.mediaDevices?.getUserMedia) return null;
  const supported = (t: string) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  };
  return FORMATS[kind].find((f) => supported(f.mimeType)) ?? null;
}
