/**
 * Generates the dummy media with espeak-ng and ffmpeg into tmp/dev-seed-media (git-ignored), then checks
 * each file with ffprobe against the spec in src/app/media.ts. Run once by a developer before
 * `upload-media`; the files aren't committed (the uploaded copies are the ones that matter,
 * and the spec regenerates equivalent files any time).
 *
 *   pnpm nx run dev-seed:generate-media     (needs Podman, for espeak-ng, and ffmpeg and
 *                                            ffprobe, with libx264, libwebp, libmp3lame and
 *                                            drawtext)
 */
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIPS, IMAGES, type ClipSpec, type ImageSpec } from '../app/media';
import { PALETTE } from '../app/pixel-art';
import { exifBlock, readGps, withExif } from './exif';
import {
  clipArgs,
  clipFile,
  imageArgs,
  imageFile,
  pixelArtArgs,
} from './ffmpeg';
import { speak } from './speak';

export const MEDIA_DIR = join(__dirname, '../../../../tmp/dev-seed-media');
const IMAGE_BYTES = { min: 50_000, max: 150_000 }; // 50–150 KB each

interface Probe {
  width?: number;
  height?: number;
  durationSeconds: number;
}

export function probe(file: string): Probe {
  const out = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,width,height:format=duration',
        '-of',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    ),
  ) as {
    streams: { codec_type: string; width?: number; height?: number }[];
    format: { duration?: string };
  };
  const video = out.streams.find((s) => s.codec_type === 'video');
  return {
    width: video?.width,
    height: video?.height,
    durationSeconds: Math.round(Number(out.format.duration ?? 0)),
  };
}

const speechFile = (id: string) => `${id}.wav`;

function generateClip(id: string, clip: ClipSpec, work: string): void {
  const label = join(work, `${id}.txt`);
  writeFileSync(label, clip.label);
  const out = join(MEDIA_DIR, clipFile(id, clip));
  execFileSync(
    'ffmpeg',
    clipArgs(clip, label, join(work, speechFile(id)), out),
    {
      stdio: 'inherit',
    },
  );
  const p = probe(out);
  const expected = {
    width: clip.width,
    height: clip.height,
    durationSeconds: clip.durationSeconds,
  };
  if (JSON.stringify(p) !== JSON.stringify(expected)) {
    throw new Error(
      `${id}: ffprobe says ${JSON.stringify(p)}, the spec ${JSON.stringify(expected)}`,
    );
  }
  console.log(
    `${clipFile(id, clip)}: ${clip.label}, ${statSync(out).size} bytes`,
  );
}

function generateImage(id: string, image: ImageSpec, work: string): void {
  if (image.pixelArt) generatePixelArt(id, image, image.pixelArt);
  else if (image.gps) generatePattern(id, image, image.gps, work);
  else throw new Error(`${id}: neither pixel art nor a GPS position`);
}

/** The drawing's pixels as they are: no label, no noise and, as the share page's, no EXIF. */
function generatePixelArt(
  id: string,
  image: ImageSpec,
  rows: readonly string[],
): void {
  const native = { width: rows[0].length, height: rows.length };
  const times = image.width / native.width;
  const pixels = rows.flatMap((row) => {
    if (row.length !== native.width) throw new Error(`${id}: uneven rows`);
    return [...row].flatMap((c) => PALETTE[c] ?? fail(`${id}: no colour ${c}`));
  });
  const out = join(MEDIA_DIR, imageFile(id));
  execFileSync('ffmpeg', pixelArtArgs(native, times, out), {
    input: Buffer.from(pixels),
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  expectSize(id, image, out);
  console.log(
    `${imageFile(id)}: ${image.label}, ${native.width}x${native.height} enlarged ${times} times, ${statSync(out).size} bytes`,
  );
}

const fail = (message: string): never => {
  throw new Error(message);
};

function expectSize(id: string, image: ImageSpec, file: string): void {
  const p = probe(file);
  if (p.width !== image.width || p.height !== image.height) {
    throw new Error(
      `${id}: ffprobe says ${p.width}x${p.height}, the spec ${image.width}x${image.height}`,
    );
  }
}

/** The test pattern with its label, and a fake GPS position in its EXIF. */
function generatePattern(
  id: string,
  image: ImageSpec,
  position: NonNullable<ImageSpec['gps']>,
  work: string,
): void {
  const label = join(work, `${id}.txt`);
  writeFileSync(label, image.label);
  const plain = join(work, imageFile(id));
  // Lower the quality until the file is inside the dummy dataset's size range.
  for (const quality of [80, 70, 60, 50, 40, 30, 20]) {
    execFileSync('ffmpeg', imageArgs(image, label, plain, quality), {
      stdio: 'inherit',
    });
    if (statSync(plain).size <= IMAGE_BYTES.max) break;
  }
  const out = join(MEDIA_DIR, imageFile(id));
  const tagged = withExif(
    readFileSync(plain),
    exifBlock(`${image.label} (dummy image for development)`, position),
    image.width,
    image.height,
  );
  writeFileSync(out, tagged);
  expectSize(id, image, out);
  const gps = readGps(tagged);
  if (!gps) throw new Error(`${id}: no GPS position in the file`);
  if (tagged.length < IMAGE_BYTES.min || tagged.length > IMAGE_BYTES.max) {
    console.warn(`${id}: ${tagged.length} bytes, outside D47's 50–150 KB`);
  }
  console.log(
    `${imageFile(id)}: ${image.label}, ${tagged.length} bytes, GPS ${gps.latitude.toFixed(4)},${gps.longitude.toFixed(4)}`,
  );
}

async function main(): Promise<void> {
  mkdirSync(MEDIA_DIR, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'dev-seed-media-'));
  try {
    await speak(
      work,
      Object.entries(CLIPS).map(([id, { voice, says }]) => ({
        file: speechFile(id),
        voice,
        says,
      })),
    );
    for (const [id, clip] of Object.entries(CLIPS))
      generateClip(id, clip, work);
    for (const [id, image] of Object.entries(IMAGES))
      generateImage(id, image, work);
    console.log(
      `Done: ${MEDIA_DIR}. Next: pnpm nx run dev-seed:transcribe-media (README in apps/dev-seed).`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`generate-media failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
