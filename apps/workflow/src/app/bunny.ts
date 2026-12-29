import { timedFetch } from '@heisreal/logging/event';
import type { SecretsService } from '@heisreal/secrets';
import { signCdnUrl, tusSignature } from '@heisreal/story-cards';
import { BunnyStreamApi } from '@heisreal/story-cards/bunny-stream';

/**
 * Bunny, as the result writer uses it (Joel, 2026-11-07: audio-picture-video.html
 * and 2026-11-06: video-bundle-rethink.html part A). The full library key never leaves
 * Google Cloud: with it the writer makes an audio story's picture video at Bunny and signs the
 * worker a one-hour upload pass for that one video, and makes Bunny show a sent story's picture for
 * its video (video-picture.ts; TL2, Joel, 2026-12-29). With the images zone's token key
 * it signs a 10-minute link to the story's picture, for the worker (its picture video). With the
 * sound zone's token
 * key it signs the worker a 2-minute link to one MP4 copy of an audio file, when the worker is
 * about to download it (Joel, 2026-11-08, single-file links on a need-to-use basis). The keys
 * come from Secret Manager and are never logged.
 */
export const WRITER_BUNNY = Symbol('WRITER_BUNNY');

const API = 'https://video.bunnycdn.com';
/** Where the worker sends its upload (Bunny's resumable uploads, as browsers use). */
export const TUS_ENDPOINT = `${API}/tusupload`;
/**
 * How long the worker's upload pass lasts: one hour. The database's fn::upload::worker_pass()
 * says the same (picture-video.int-spec.ts checks them together): a Moderator waits that long
 * after the picture video's row is made before approving (storyFile.reviewableFrom).
 */
export const UPLOAD_PASS_SECONDS = 3600;
/** How long a link for the worker to read a story's picture lasts: 10 minutes. */
export const PICTURE_LINK_SECONDS = 600;
/**
 * How long at most the link Bunny fetches a video's picture through lasts (RE-4, Joel, 2026-11-17):
 * 15 seconds, and never past the moment the writer gives up on Bunny ({@link WriterBunny.setPicture},
 * `giveUpAt`), so a call the writer gave up on can't fetch the picture later. Bunny refuses an expired link ("Origin returned
 * HTTP 403") and leaves the thumbnail as it was.
 */
export const BUNNY_PICTURE_LINK_SECONDS = 15;
/**
 * Bunny's own frame of the video: the frames it made are named `thumbnail_<n>.jpg`.
 */
const BUNNY_FRAME = 'thumbnail_1.jpg';
/**
 * How long a link to an audio file's sound lasts: only long enough to start its download,
 * which the worker does at once. Bunny checks a link when the download starts, not while it runs.
 */
export const SOUND_LINK_SECONDS = 120;
/** The MP4 copies Bunny makes (its docs, "MP4 downloads"): the only files a sound link may name. */
export const SOUND_HEIGHTS = [240, 360, 480, 720, 1080] as const;
const TIMEOUT_MS = 15_000;
/**
 * How long the question about a file's real size may take. With a picture's 20 seconds
 * (video-picture.ts) it stays under the 50 the worker waits for the writer.
 */
const SIZE_TIMEOUT_MS = 10_000;

/** Bunny's video ids are GUIDs; anything else never reaches a URL. */
export const VIDEO_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** One path segment at Bunny (fn::media::safe_segment), e.g. `thumbnail_1a2b3c4d.jpg`. */
const FILE_NAME = /^(?![.]+$)[A-Za-z0-9._-]{1,200}$/;
/** A story's own picture (fn::media::own_image). */
const PICTURE = /^stories\/[A-Za-z0-9_]{1,64}\/[0-9a-f]{32}\.webp$/;

/** Bunny wouldn't do what we asked, with a short code for the job's lastError. */
export class BunnyCallFailed extends Error {
  override name = 'BunnyCallFailed';
  constructor(readonly code: string) {
    super(code);
  }
}

/** {@link WriterBunny.videoStatus}'s answer. */
export type BunnyVideoStatus = 'failed' | 'ready' | 'encoding' | 'gone';
/**
 * Bunny's video status (https://docs.bunny.net/reference/video_getvideo), as the media worker
 * reads it (apps/media-worker bunny.ts): 4 finished, 5 error, 6 upload failed; the rest are
 * still on their way.
 */
const FINISHED = 4;
const FAILED = new Set([5, 6]);

/** The worker's one-hour pass to upload to one video (the contract's `UploadPass`). */
export interface UploadPass {
  uploadUrl: string;
  headers: {
    AuthorizationSignature: string;
    AuthorizationExpire: string;
    VideoId: string;
    LibraryId: string;
  };
  expiresAt: string;
}

export interface WriterBunny {
  /** Makes an empty video titled `title` (its story's id); answers its id. */
  createVideo(title: string): Promise<string>;
  /** Whether Bunny still has the video (a picture video made for an earlier try). */
  exists(videoId: string): Promise<boolean>;
  /**
   * What Bunny says of the video now (Part 1a: the writer's own look before it believes a
   * "failed" answer, so the worker can never make a file unusable): `failed` (Bunny couldn't
   * encode it, or its upload failed), `ready`, `encoding` (still working, or not started), or
   * `gone` (no such video).
   */
  videoStatus(videoId: string): Promise<BunnyVideoStatus>;
  /**
   * The real size in bytes of the file uploaded for the video (RM1, Joel, 2026-12-29). Throws
   * {@link BunnyCallFailed} when Bunny gives none: `bunny_size_missing` when the same question may
   * be answered soon, `bunny_refused` when Bunny refuses it.
   */
  originalBytes(videoId: string): Promise<number>;
  /** The thumbnail file Bunny names for the video now. Cut off once `signal` aborts. */
  thumbnailName(videoId: string, signal?: AbortSignal): Promise<string>;
  /**
   * Tells Bunny to show the story's picture `path` for the video, fetched through a link signed for
   * this call only, or its own frame (null). The link lasts 15 seconds, or until `giveUpAt` (when the
   * writer stops waiting, in ms) if that is sooner; with no whole second left, Bunny isn't asked. Bunny answers once it is saved. Bunny
   * must have processed the video: asked earlier, it answers yes but keeps no picture.
   */
  setPicture(
    videoId: string,
    path: string | null,
    giveUpAt: number,
    signal?: AbortSignal,
  ): Promise<void>;
  /** The worker's upload pass for that one video, for an hour from now. */
  uploadPass(videoId: string, now?: number): Promise<UploadPass>;
  /** A 10-minute link to a story's picture, or null if the path isn't one. */
  pictureUrl(path: string, now?: number): Promise<string | null>;
  /**
   * A 2-minute link to one MP4 copy (`height`p) of a video's sound, read straight from the
   * library's storage through the sound zone, which keeps no copies; null if the video id or
   * height isn't one.
   */
  soundUrl(
    videoId: string,
    height: number,
    now?: number,
  ): Promise<{ url: string; expiresAt: string } | null>;
}

export interface WriterBunnyConfig {
  libraryId: string;
  imagesCdnHost: string;
  /** The sound zone's host (a pull zone over the library's storage, with no cache). */
  soundCdnHost: string;
  /** Read once a few minutes old, so a rotated key arrives without a redeploy. */
  libraryKey: () => Promise<string>;
  imagesTokenKey: () => Promise<string>;
  soundTokenKey: () => Promise<string>;
}

export class BunnyLibrary implements WriterBunny {
  // The signing keys, read when a call needs them (both rotate at Bunny).
  private signingKeys: {
    library: string;
    images: string;
    sound: string;
  } | null = null;

  constructor(
    private readonly config: WriterBunnyConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /** Reads the keys (Secret Manager's cache reads them again once a few minutes old). */
  private async refreshKeys(): Promise<void> {
    let library: string;
    let images: string;
    let sound: string;
    try {
      library = (await this.config.libraryKey()).trim();
      images = (await this.config.imagesTokenKey()).trim();
      sound = (await this.config.soundTokenKey()).trim();
    } catch {
      throw new BunnyCallFailed('key_unavailable');
    }
    if (!library || !images || !sound) {
      throw new BunnyCallFailed('key_unavailable');
    }
    this.signingKeys = { library, images, sound };
  }

  private keys() {
    if (!this.signingKeys) throw new BunnyCallFailed('key_unavailable');
    return this.signingKeys;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    await this.refreshKeys();
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await timedFetch('bunny', this.fetcher)(
        `${API}/library/${this.config.libraryId}/videos${path}`,
        {
          method,
          headers: {
            AccessKey: this.keys().library,
            Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          // The library key goes to Bunny's API only, never on to wherever a redirect points.
          redirect: 'error',
          signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        },
      );
    } catch {
      throw new BunnyCallFailed('bunny_unreachable');
    }
  }

  private static fail(res: Response): never {
    if (res.status === 401 || res.status === 403) {
      throw new BunnyCallFailed('bunny_refused');
    }
    if (res.status === 429 || res.status >= 500) {
      throw new BunnyCallFailed('bunny_unreachable');
    }
    throw new BunnyCallFailed('bunny_error');
  }

  async createVideo(title: string): Promise<string> {
    const res = await this.call('POST', '', { title });
    if (!res.ok) BunnyLibrary.fail(res);
    const { guid } = (await res.json().catch(() => ({}))) as { guid?: unknown };
    if (typeof guid !== 'string' || !VIDEO_ID.test(guid)) {
      throw new BunnyCallFailed('bunny_bad_reply');
    }
    return guid;
  }

  async exists(videoId: string): Promise<boolean> {
    if (!VIDEO_ID.test(videoId)) return false;
    const res = await this.call('GET', `/${videoId}`);
    if (res.status === 404) return false;
    if (!res.ok) BunnyLibrary.fail(res);
    return true;
  }

  async videoStatus(videoId: string): Promise<BunnyVideoStatus> {
    if (!VIDEO_ID.test(videoId)) throw new BunnyCallFailed('bunny_error');
    const res = await this.call('GET', `/${videoId}`);
    if (res.status === 404) return 'gone';
    if (!res.ok) BunnyLibrary.fail(res);
    const { status } = (await res.json().catch(() => ({}))) as {
      status?: unknown;
    };
    if (typeof status !== 'number')
      throw new BunnyCallFailed('bunny_bad_reply');
    if (FAILED.has(status)) return 'failed';
    return status === FINISHED ? 'ready' : 'encoding';
  }

  async originalBytes(videoId: string): Promise<number> {
    await this.refreshKeys();
    const stream = new BunnyStreamApi(
      this.config.libraryId,
      this.keys().library,
      this.fetcher,
    );
    let bytes: number | null;
    try {
      bytes = await stream.originalBytes(videoId, SIZE_TIMEOUT_MS);
    } catch {
      throw new BunnyCallFailed('bunny_refused');
    }
    if (bytes === null) throw new BunnyCallFailed('bunny_size_missing');
    return bytes;
  }

  async thumbnailName(videoId: string, signal?: AbortSignal): Promise<string> {
    if (!VIDEO_ID.test(videoId)) throw new BunnyCallFailed('bunny_error');
    const res = await this.call('GET', `/${videoId}`, undefined, signal);
    if (!res.ok) BunnyLibrary.fail(res);
    const { thumbnailFileName } = (await res.json().catch(() => ({}))) as {
      thumbnailFileName?: unknown;
    };
    if (
      typeof thumbnailFileName !== 'string' ||
      !FILE_NAME.test(thumbnailFileName)
    ) {
      throw new BunnyCallFailed('bunny_bad_reply');
    }
    return thumbnailFileName;
  }

  async setPicture(
    videoId: string,
    path: string | null,
    giveUpAt: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!VIDEO_ID.test(videoId)) throw new BunnyCallFailed('bunny_error');
    await this.refreshKeys();
    const now = Date.now();
    // Whole seconds, both rounded down: a link ends on one.
    const seconds = Math.min(
      BUNNY_PICTURE_LINK_SECONDS,
      Math.floor(giveUpAt / 1000) - Math.floor(now / 1000),
    );
    if (path !== null && seconds < 2) {
      throw new BunnyCallFailed('bunny_unreachable');
    }
    const source =
      path === null ? BUNNY_FRAME : this.signPicture(path, now, seconds);
    if (!source) throw new BunnyCallFailed('picture_unsafe');
    const res = await this.call(
      'POST',
      `/${videoId}/thumbnail?thumbnailUrl=${encodeURIComponent(source)}`,
      undefined,
      signal,
    );
    if (!res.ok) BunnyLibrary.fail(res);
  }

  async uploadPass(videoId: string, now = Date.now()): Promise<UploadPass> {
    await this.refreshKeys();
    const expires = Math.floor(now / 1000) + UPLOAD_PASS_SECONDS;
    const { libraryId } = this.config;
    return {
      uploadUrl: TUS_ENDPOINT,
      headers: {
        AuthorizationSignature: tusSignature(
          libraryId,
          this.keys().library,
          expires,
          videoId,
        ),
        AuthorizationExpire: String(expires),
        VideoId: videoId,
        LibraryId: libraryId,
      },
      expiresAt: new Date(expires * 1000).toISOString(),
    };
  }

  async pictureUrl(path: string, now = Date.now()): Promise<string | null> {
    await this.refreshKeys();
    return this.signPicture(path, now, PICTURE_LINK_SECONDS);
  }

  async soundUrl(
    videoId: string,
    height: number,
    now = Date.now(),
  ): Promise<{ url: string; expiresAt: string } | null> {
    if (
      !VIDEO_ID.test(videoId) ||
      !(SOUND_HEIGHTS as readonly number[]).includes(height)
    ) {
      return null;
    }
    await this.refreshKeys();
    const expires = Math.floor(now / 1000) + SOUND_LINK_SECONDS;
    const url = signCdnUrl(
      this.config.soundCdnHost,
      `${videoId}/play_${height}p.mp4`,
      this.keys().sound,
      expires,
    );
    return url
      ? { url, expiresAt: new Date(expires * 1000).toISOString() }
      : null;
  }

  private signPicture(
    path: string,
    now: number,
    seconds: number,
  ): string | null {
    if (!PICTURE.test(path)) return null;
    return signCdnUrl(
      this.config.imagesCdnHost,
      path,
      this.keys().images,
      Math.floor(now / 1000) + seconds,
    );
  }
}

type Env = Record<string, string | undefined>;
const VARIABLES = [
  'BUNNY_STREAM_LIBRARY_ID',
  'BUNNY_STREAM_API_KEY_SECRET',
  'BUNNY_IMAGES_CDN_HOST',
  'BUNNY_IMAGES_TOKEN_KEY_SECRET',
  'BUNNY_SOUND_CDN_HOST',
  'BUNNY_SOUND_TOKEN_KEY_SECRET',
] as const;
const HOST =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const FORMATS: Record<(typeof VARIABLES)[number], RegExp> = {
  BUNNY_STREAM_LIBRARY_ID: /^[0-9]{1,12}$/,
  BUNNY_STREAM_API_KEY_SECRET: /^[A-Za-z0-9_-]{1,255}$/,
  BUNNY_IMAGES_CDN_HOST: HOST,
  BUNNY_IMAGES_TOKEN_KEY_SECRET: /^[A-Za-z0-9_-]{1,255}$/,
  BUNNY_SOUND_CDN_HOST: HOST,
  BUNNY_SOUND_TOKEN_KEY_SECRET: /^[A-Za-z0-9_-]{1,255}$/,
};
/** How long a key read from Secret Manager is used before it is read again. */
const KEY_MAX_AGE_MS = 5 * 60_000;

/**
 * Bunny on when every variable is set (OpenTofu, modules/gcp/media.tf), off (null) when none is:
 * then no picture video is made (the render routes answer 503 and the worker tries later).
 * Anything in between fails startup.
 */
export function writerBunnyFromEnv(
  secrets: Pick<SecretsService, 'get'>,
  env: Env = process.env,
): WriterBunny | null {
  const value = (k: (typeof VARIABLES)[number]) => env[k]?.trim() ?? '';
  const missing = VARIABLES.filter((k) => value(k) === '');
  if (missing.length === VARIABLES.length) return null;
  if (missing.length > 0) {
    throw new Error(
      `Bunny needs every variable or none; missing ${missing.join(', ')}`,
    );
  }
  const malformed = VARIABLES.filter((k) => !FORMATS[k].test(value(k)));
  if (malformed.length > 0)
    throw new Error(`Malformed ${malformed.join(', ')}`);
  return new BunnyLibrary({
    libraryId: value('BUNNY_STREAM_LIBRARY_ID'),
    imagesCdnHost: value('BUNNY_IMAGES_CDN_HOST'),
    soundCdnHost: value('BUNNY_SOUND_CDN_HOST'),
    libraryKey: () =>
      secrets.get(value('BUNNY_STREAM_API_KEY_SECRET'), 'latest', {
        maxAgeMs: KEY_MAX_AGE_MS,
      }),
    imagesTokenKey: () =>
      secrets.get(value('BUNNY_IMAGES_TOKEN_KEY_SECRET'), 'latest', {
        maxAgeMs: KEY_MAX_AGE_MS,
      }),
    soundTokenKey: () =>
      secrets.get(value('BUNNY_SOUND_TOKEN_KEY_SECRET'), 'latest', {
        maxAgeMs: KEY_MAX_AGE_MS,
      }),
  });
}
