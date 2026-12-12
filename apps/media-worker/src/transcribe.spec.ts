import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BunnyLibrary } from './bunny';
import { RecogniserUnavailable } from './parakeet';
import type { Recognition } from './recogniser';
import { SoundTranscriber } from './transcribe';

/**
 * A transcribe job's sound (TC4): the smallest MP4 copy Bunny has of the file, each try through a
 * fresh link the writer signs, handed to the recogniser, and nothing left on the machine after.
 */
describe('a transcribe job’s sound and speech', () => {
  const VIDEO = '33333333-3333-4333-8333-333333333333';
  const HEARD: Recognition = {
    language: 'en',
    segments: [{ start: 0, end: 1, text: 'Hello.' }],
  };
  let workDir: string;
  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'transcribe-spec-'));
  });
  afterEach(() => rm(workDir, { recursive: true, force: true }));

  const bunny = (video: object | null): BunnyLibrary => ({
    video: async () => video,
  });
  /** Bunny's sound zone: 404 for each height in `missing`, the sound for the rest. */
  const zone = (missing: number[]) => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      const height = Number(/play_(\d+)p/.exec(url)?.[1]);
      return missing.includes(height)
        ? new Response('', { status: 404 })
        : new Response(`sound ${height}`, { status: 200 });
    }) as typeof fetch;
    return { asked, fetcher };
  };
  const links = async (height: number) =>
    `https://sound.example/${VIDEO}/play_${height}p.mp4?token=t`;

  it('tries the smallest copy first, gives the recogniser that sound, and removes it after (REQ-TRN-010)', async () => {
    const { asked, fetcher } = zone([360]);
    let heard = '';
    const transcriber = new SoundTranscriber({
      bunny: bunny({ status: 4, availableResolutions: '720p,360p,480p' }),
      workDir,
      fetcher,
      recogniser: {
        recognise: async (file) => {
          heard = await readFile(file, 'utf8');
          return HEARD;
        },
      },
    });
    await expect(transcriber.transcribe(VIDEO, links)).resolves.toEqual({
      recognition: HEARD,
    });
    expect(asked.map((u) => /play_(\d+)p/.exec(u)?.[1])).toEqual([
      '360',
      '480',
    ]);
    expect(heard).toBe('sound 480');
    expect(await readdir(workDir)).toEqual([]);
  });

  it.each([
    ['Bunny has no such video', null, 'source_gone'],
    ['Bunny hasn’t finished it', { status: 3 }, 'source_not_ready'],
  ])('fails when %s, before downloading anything', async (_, video, code) => {
    const { asked, fetcher } = zone([]);
    const transcriber = new SoundTranscriber({
      bunny: bunny(video),
      workDir,
      fetcher,
      recogniser: { recognise: async () => HEARD },
    });
    await expect(transcriber.transcribe(VIDEO, links)).resolves.toEqual({
      failure: code,
    });
    expect(asked).toEqual([]);
  });

  it('fails source_missing with no copy, and recognition_failed when the recogniser throws, leaving nothing behind', async () => {
    const none = new SoundTranscriber({
      bunny: bunny({ status: 4, availableResolutions: '360p' }),
      workDir,
      fetcher: zone([360, 480, 720]).fetcher,
      recogniser: { recognise: async () => HEARD },
    });
    await expect(none.transcribe(VIDEO, links)).resolves.toEqual({
      failure: 'source_missing',
    });
    let file = '';
    const broken = new SoundTranscriber({
      bunny: bunny({ status: 4, availableResolutions: '360p' }),
      workDir,
      fetcher: zone([]).fetcher,
      recogniser: {
        recognise: async (f) => {
          file = f;
          throw new Error('out of memory');
        },
      },
    });
    await expect(broken.transcribe(VIDEO, links)).resolves.toEqual({
      failure: 'recognition_failed',
    });
    expect(existsSync(file)).toBe(false);
    expect(await readdir(workDir)).toEqual([]);
  });

  it('says the recogniser is unavailable, not that the file failed, when Podman can’t run it (REQ-TRN-018)', async () => {
    const transcriber = new SoundTranscriber({
      bunny: bunny({ status: 4, availableResolutions: '360p' }),
      workDir,
      fetcher: zone([]).fetcher,
      recogniser: {
        recognise: async () => {
          throw new RecogniserUnavailable('podman_125');
        },
      },
    });
    await expect(transcriber.transcribe(VIDEO, links)).resolves.toEqual({
      unavailable: 'podman_125',
    });
    expect(await readdir(workDir)).toEqual([]);
  });

  it('stops when the writer says so instead of giving a link', async () => {
    const transcriber = new SoundTranscriber({
      bunny: bunny({ status: 4, availableResolutions: '360p' }),
      workDir,
      fetcher: zone([]).fetcher,
      recogniser: { recognise: async () => HEARD },
    });
    await expect(
      transcriber.transcribe(VIDEO, async () => null),
    ).resolves.toEqual({ stopped: true });
  });
});
