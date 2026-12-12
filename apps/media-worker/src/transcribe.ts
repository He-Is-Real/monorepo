import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BunnyFailure, type BunnyLibrary } from './bunny';
import { RecogniserUnavailable } from './parakeet';
import type { Recogniser, Recognition } from './recogniser';
import {
  downloadTo,
  MAX_SOURCE_BYTES,
  mp4Heights,
  RenderFailure,
  type SoundLinks,
} from './render';

/**
 * The recognition, a short failure code for the job (mediaJob.lastError), `stopped`: the
 * writer said to stop when asked for the sound, or `unavailable`: the recogniser itself can't run
 * on this machine (TC9), which is no fault of the file's and never counts against the job.
 */
export type TranscribeResult =
  | { recognition: Recognition }
  | { failure: string }
  | { stopped: true }
  | { unavailable: string };

export interface Transcriber {
  /** The speech of `videoId`'s sound, read through `soundLinks`. */
  transcribe(
    videoId: string,
    soundLinks: SoundLinks,
  ): Promise<TranscribeResult>;
}

export interface SoundTranscriberConfig {
  /** Reads the video's status and sizes with the library's read-only key. */
  bunny: BunnyLibrary;
  recogniser: Recogniser;
  /** Where the job's sound goes (in memory, $XDG_RUNTIME_DIR), only while the job runs. */
  workDir: string;
  fetcher?: typeof fetch;
}

/**
 * A transcribe job's sound and speech (TC4): Bunny's smallest MP4 copy of the story's file (the
 * sound is what counts, so the smallest picture is enough), each try through a fresh 2-minute
 * link the writer signs just before the download, as a render's; then the recogniser. The sound
 * lives in a folder of its own, removed when the job ends.
 */
export class SoundTranscriber implements Transcriber {
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: SoundTranscriberConfig) {
    this.fetcher = config.fetcher ?? fetch;
  }

  async transcribe(
    videoId: string,
    soundLinks: SoundLinks,
  ): Promise<TranscribeResult> {
    const dir = await mkdtemp(join(this.config.workDir, 'transcribe-'));
    try {
      const sound = join(dir, 'sound.mp4');
      const fetched = await this.fetchSound(videoId, soundLinks, sound);
      if (fetched !== 'fetched') return fetched;
      try {
        return { recognition: await this.config.recogniser.recognise(sound) };
      } catch (err) {
        if (err instanceof RecogniserUnavailable) {
          return { unavailable: err.code };
        }
        return { failure: 'recognition_failed' };
      }
    } catch (err) {
      if (err instanceof RenderFailure) return { failure: err.code };
      if (err instanceof BunnyFailure) return { failure: err.code };
      throw err;
    } finally {
      // Nothing of the story stays on the machine.
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async fetchSound(
    videoId: string,
    soundLinks: SoundLinks,
    to: string,
  ): Promise<'fetched' | { stopped: true } | { failure: string }> {
    const video = await this.config.bunny.video(videoId);
    if (video === null) return { failure: 'source_gone' };
    if (video.status !== 4) return { failure: 'source_not_ready' };
    const smallestFirst = mp4Heights(video.availableResolutions).sort(
      (a, b) => a - b,
    );
    for (const height of smallestFirst) {
      const url = await soundLinks(height);
      if (url === null) return { stopped: true };
      const got = await downloadTo(
        this.fetcher,
        url,
        {},
        to,
        MAX_SOURCE_BYTES,
        'source_unreachable',
        true,
      );
      if (got) return 'fetched';
    }
    return { failure: 'source_missing' };
  }
}
