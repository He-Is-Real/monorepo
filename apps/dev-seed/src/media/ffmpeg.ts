import { type ClipSpec, type ImageSpec } from '../app/media';

/**
 * ffmpeg arguments for the dummy media: a moving test pattern with its label burned in and
 * speech (video), speech (audio), a still test pattern with its label, or pixel art (image). Arguments are
 * passed as an array (no shell). The label is read from a file (`textfile`), so it needs no
 * escaping. Small on purpose: low frame rate, high CRF, mono 64 kb/s audio.
 */
export function clipArgs(
  clip: ClipSpec,
  labelFile: string,
  speechFile: string,
  out: string,
): string[] {
  const d = String(clip.durationSeconds);
  // The speech a moment in, then silence to the clip's length.
  const sound = ['-af', 'adelay=300:all=1,apad', '-ar', '44100', '-t', d];
  if (clip.kind === 'audio') {
    return [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      speechFile,
      ...sound,
      '-ac',
      '1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      out,
    ];
  }
  const size = `${clip.width}x${clip.height}`;
  const fontSize = Math.max(
    14,
    Math.round(Math.min(clip.width ?? 0, clip.height ?? 0) / 14),
  );
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=12:duration=${d}`,
    '-i',
    speechFile,
    '-vf',
    `drawtext=textfile=${labelFile}:font=Sans:fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=8:x=(w-text_w)/2:y=(h-text_h)/2`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '32',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-ac',
    '1',
    ...sound,
    '-movflags',
    '+faststart',
    out,
  ];
}

export function imageArgs(
  image: ImageSpec,
  labelFile: string,
  out: string,
  quality = 70,
): string[] {
  const size = `${image.width}x${image.height}`;
  const fontSize = Math.round(Math.min(image.width, image.height) / 14);
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=1:duration=1`,
    '-vf',
    `noise=alls=24:allf=u,drawtext=textfile=${labelFile}:font=Sans:fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=12:x=(w-text_w)/2:y=(h-text_h)/2`,
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    String(quality),
    out,
  ];
}

/**
 * Pixel art from raw RGB pixels on stdin, enlarged `times` with hard edges and stored lossless:
 * every pixel of the drawing is one flat square.
 */
export function pixelArtArgs(
  native: { width: number; height: number },
  times: number,
  out: string,
): string[] {
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${native.width}x${native.height}`,
    '-i',
    'pipe:0',
    '-vf',
    `scale=iw*${times}:ih*${times}:flags=neighbor`,
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-pix_fmt',
    'bgra',
    '-lossless',
    '1',
    out,
  ];
}

/** File names for the generated media, by id. */
export const clipFile = (id: string, clip: ClipSpec) =>
  `${id}.${clip.kind === 'audio' ? 'mp3' : 'mp4'}`;
export const imageFile = (id: string) => `${id}.webp`;
