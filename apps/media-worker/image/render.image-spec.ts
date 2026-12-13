import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ffmpegArgs, type PictureFormat } from '../src/render';

/**
 * The worker image's ffmpeg makes an audio story's picture video with the worker's own arguments
 * (src/render.ts ffmpegArgs), for a story's WebP and for the site's default JPEG background
 * (CWA-31: one image that can do every job). Run against a built image, in CI on both processors
 * (.github/workflows/worker-os.yml) or by hand:
 *
 *   MEDIA_WORKER_IMAGE=localhost/media-worker:test pnpm nx run media-worker:image-test
 *
 * The sound is a generated tone in an MP4, as Bunny serves a story's copy; nothing of a story is
 * used. Needs Podman.
 */
const run = promisify(execFile);
const image = process.env['MEDIA_WORKER_IMAGE'] ?? '';

/** A command in the image, offline, with the test's folder at /w. */
const inImage = (dir: string, command: string, args: string[]) =>
  run(
    'podman',
    [
      'run',
      '--rm',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=all',
      '--security-opt=no-new-privileges',
      '--entrypoint',
      command,
      '-v',
      `${dir}:/w:Z`,
      image,
      ...args,
    ],
    { maxBuffer: 1024 * 1024 },
  );

describe.skipIf(!image)('the worker image', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'media-worker-image-'));
    // The image runs as nobody.
    await chmod(dir, 0o777);
    await copyFile(
      join(__dirname, '..', 'assets', 'default-audio-background.jpg'),
      join(dir, 'picture.jpeg'),
    );
    const ffmpeg = (args: string[]) =>
      inImage(dir, 'ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args]);
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-c:a',
      'aac',
      '/w/sound.mp4',
    ]);
    await ffmpeg([
      '-i',
      '/w/picture.jpeg',
      '-c:v',
      'libwebp',
      '/w/picture.webp',
    ]);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each<PictureFormat>(['jpeg', 'webp'])(
    'makes a picture video from a %s picture and the story’s sound with the worker’s ffmpeg arguments',
    async (format) => {
      const out = `/w/out-${format}.mp4`;
      await inImage(
        dir,
        'ffmpeg',
        ffmpegArgs(`/w/picture.${format}`, format, '/w/sound.mp4', out),
      );
      const { stdout } = await inImage(dir, 'ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name:format=duration',
        '-of',
        'json',
        out,
      ]);
      const probe = JSON.parse(stdout) as {
        streams: { codec_type: string; codec_name: string }[];
        format: { duration: string };
      };
      expect(probe.streams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ codec_type: 'video', codec_name: 'h264' }),
          expect.objectContaining({ codec_type: 'audio', codec_name: 'aac' }),
        ]),
      );
      expect(Number(probe.format.duration)).toBeGreaterThan(2.5);
    },
  );
});
