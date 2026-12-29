import { timedFetch } from '@heisreal/logging/event';
import { Logger } from '@nestjs/common';
import type { SecretsService } from '@heisreal/secrets';
import { tusSignature } from './upload-signing';

/**
 * Bunny Stream (M2 plan PR 7): api-user creates each story's video, signs the
 * browser's TUS upload for it, checks it arrived and deletes replaced ones; api-user and api-admin
 * delete a deleted story's videos at once (the owner's Delete, an Admin's Delete: Joel
 * 2026-11-14). The library key (`bunny-stream-api-key`, which only those two may read:
 * `upload_key_readers`, bunny root, and api-admin's own grant) comes from Secret Manager at startup
 * and is never logged. Video and audio both go to the library (in Frankfurt): an audio story
 * is an audio-only upload Bunny encodes like a video. Without `BUNNY_STREAM_API_KEY_SECRET` the
 * client is off (null): uploads answer `503`, and deleted stories' videos wait for the nightly
 * orphan sweep.
 */
export const BUNNY_STREAM = Symbol('BUNNY_STREAM');

const API = 'https://video.bunnycdn.com';
/** Where the browser sends the TUS upload (infra/terraform/README.md, "Uploads"). */
export const TUS_ENDPOINT = `${API}/tusupload`;
const TIMEOUT_MS = 15_000;

/**
 * Bunny's video statuses (https://docs.bunny.net/reference/video_getvideo): 0 created (nothing
 * uploaded yet), 1 uploaded, 2 processing, 3 transcoding, 4 finished, 5 error (couldn't be
 * encoded), 6 upload failed, 7–8 still being prepared (just-in-time encoding).
 */
export interface StreamVideo {
  status: number;
  /** Seconds, once Bunny has read the file (0 before). */
  length: number;
  /**
   * The height of the largest MP4 copy Bunny made of it (`<id>/play_<height>p.mp4`), or null if
   * it has none: encoded before the library made MP4 copies, not encoded yet, or no picture to
   * encode. Bunny makes one per encoded resolution, up to 1080p.
   */
  mp4Height: number | null;
  /**
   * The file name of the picture Bunny shows for it now (`thumbnailFileName`: `thumbnail.jpg`, or
   * a new `thumbnail_<random>.jpg` each time a picture is set), or null if Bunny names none or
   * something that isn't a plain file name.
   */
  thumbnailFileName?: string | null;
  /**
   * The SHA-256 (lower-case hex) of the uploaded file Bunny made the video from (`originalHash`),
   * or null until it has one. Read it only while `status` is {@link VIDEO_FINISHED}. A re-encode
   * keeps it. An audio file's is of Bunny's own video copy of it.
   */
  originalHash?: string | null;
}

/** Bunny's "finished" among the statuses above. */
export const VIDEO_FINISHED = 4;

/** What RequestUpload returns for the browser's TUS client: the contract's `UploadTarget` bits. */
export interface SignedUpload {
  uploadUrl: string;
  headers: {
    AuthorizationSignature: string;
    AuthorizationExpire: string;
    VideoId: string;
    LibraryId: string;
  };
  expiresAt: string;
}

/** The Bunny Stream calls uploads need; a fake stands in for it in the integration tests. */
export interface BunnyStream {
  /** Creates an empty video titled `title` (the story id only); answers its id. */
  createVideo(title: string): Promise<string>;
  /** The video, or null if Bunny has none with that id. Once `signal` aborts, it is cut off. */
  video(id: string, signal?: AbortSignal): Promise<StreamVideo | null>;
  /**
   * The size in bytes of the file that was uploaded for it, which Bunny keeps
   * (`original_files_keep`, infra/terraform/modules/bunny) and measures as soon as it has arrived.
   * Null when Bunny gives none now and the same call may work soon: too many calls (429), an error
   * of its own, no answer within `timeoutMs`, or nothing measured yet. Throws when it refuses.
   */
  originalBytes(id: string, timeoutMs?: number): Promise<number | null>;
  /** Deletes it; a video that's already gone is fine. */
  deleteVideo(id: string): Promise<void>;
  /**
   * A TUS upload link for that video only, valid until `endsAt`: the database's answer
   * (fn::upload::link_ends), never a length of our own.
   */
  sign(videoId: string, endsAt: Date): SignedUpload;
}

const LIBRARY = /^[0-9]{1,12}$/;
const SECRET = /^[A-Za-z0-9_-]{1,255}$/;
/** Bunny's video ids are GUIDs; anything else never reaches a URL. */
export const VIDEO_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** One path segment at Bunny, e.g. `thumbnail_1a2b3c4d.jpg` (fn::media::safe_segment). */
const FILE_NAME = /^[A-Za-z0-9._-]{1,200}$/;
const SHA256 = /^[0-9A-Fa-f]{64}$/;

export class BunnyStreamApi implements BunnyStream {
  constructor(
    private readonly libraryId: string,
    private readonly key: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async call(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const res = await timedFetch('bunny', this.fetcher)(
      `${API}/library/${this.libraryId}/videos${path}`,
      {
        method,
        headers: {
          AccessKey: this.key,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        // The library key goes to Bunny's API only, never on to wherever a redirect points.
        redirect: 'error',
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      },
    );
    return res;
  }

  async createVideo(title: string): Promise<string> {
    const res = await this.call('POST', '', { title });
    if (!res.ok) throw new Error(`Bunny Stream create answered ${res.status}`);
    const { guid } = (await res.json()) as { guid?: unknown };
    if (typeof guid !== 'string' || !VIDEO_ID.test(guid)) {
      throw new Error('Bunny Stream create answered no video id');
    }
    return guid;
  }

  async video(id: string, signal?: AbortSignal): Promise<StreamVideo | null> {
    if (!VIDEO_ID.test(id)) return null;
    const res = await this.call('GET', `/${id}`, undefined, signal);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Bunny Stream get answered ${res.status}`);
    const v = (await res.json()) as {
      status?: unknown;
      length?: unknown;
      hasMP4Fallback?: unknown;
      availableResolutions?: unknown;
      thumbnailFileName?: unknown;
      originalHash?: unknown;
    };
    return {
      status: typeof v.status === 'number' ? v.status : -1,
      length: typeof v.length === 'number' ? v.length : 0,
      mp4Height:
        v.hasMP4Fallback === true ? largestMp4(v.availableResolutions) : null,
      thumbnailFileName:
        typeof v.thumbnailFileName === 'string' &&
        FILE_NAME.test(v.thumbnailFileName) &&
        !/^[.]+$/.test(v.thumbnailFileName)
          ? v.thumbnailFileName
          : null,
      originalHash:
        typeof v.originalHash === 'string' && SHA256.test(v.originalHash)
          ? v.originalHash.toLowerCase()
          : null,
    };
  }

  async originalBytes(
    id: string,
    timeoutMs = TIMEOUT_MS,
  ): Promise<number | null> {
    if (!VIDEO_ID.test(id)) return null;
    let res: Response;
    let body: {
      success?: unknown;
      data?: { originals?: unknown } | null;
    } | null;
    try {
      res = await this.call(
        'GET',
        `/${id}/storage`,
        undefined,
        AbortSignal.timeout(timeoutMs),
      );
      // A 429 has no body.
      body = res.ok ? ((await res.json()) as typeof body) : null;
    } catch {
      return null;
    }
    if (!res.ok && res.status !== 429 && res.status < 500) {
      throw new Error(`Bunny Stream storage answered ${res.status}`);
    }
    // An answer that says it failed has no size, whatever else it holds.
    const bytes = body?.success === false ? null : body?.data?.originals;
    return Number.isSafeInteger(bytes) && (bytes as number) > 0
      ? (bytes as number)
      : null;
  }

  async deleteVideo(id: string): Promise<void> {
    if (!VIDEO_ID.test(id)) return;
    const res = await this.call('DELETE', `/${id}`);
    if (!res.ok && res.status !== 404) {
      throw new Error(`Bunny Stream delete answered ${res.status}`);
    }
  }

  sign(videoId: string, endsAt: Date): SignedUpload {
    return signUpload(this.libraryId, this.key, videoId, endsAt);
  }
}

/** Bunny makes MP4 copies up to 1080p (Bunny's docs, "MP4 downloads"). */
const MP4_MAX_HEIGHT = 1080;

/**
 * The largest MP4 copy among `availableResolutions` ("360p,480p,720p", the renditions Bunny has
 * finished): the highest up to 1080p, or the lowest if every one is above it (Bunny then makes
 * that one), or null if there are none.
 */
function largestMp4(resolutions: unknown): number | null {
  if (typeof resolutions !== 'string') return null;
  const heights = resolutions
    .split(',')
    .map((r) => /^([0-9]{3,4})p$/.exec(r.trim())?.[1])
    .filter((h): h is string => h !== undefined)
    .map(Number);
  if (heights.length === 0) return null;
  const within = heights.filter((h) => h <= MP4_MAX_HEIGHT);
  return within.length > 0 ? Math.max(...within) : Math.min(...heights);
}

/**
 * Bunny's TUS headers for `videoId`, expiring at `endsAt` rounded down to the second (Bunny's
 * `AuthorizationExpire` is a UNIX time in seconds), so the link never outlasts the database's time.
 * Bunny drops an unfinished upload when the first link it began with ends: a later link carries
 * on only an upload whose first link is still valid.
 */
export function signUpload(
  libraryId: string,
  key: string,
  videoId: string,
  endsAt: Date,
): SignedUpload {
  const expires = Math.floor(endsAt.getTime() / 1000);
  return {
    uploadUrl: TUS_ENDPOINT,
    headers: {
      AuthorizationSignature: tusSignature(libraryId, key, expires, videoId),
      AuthorizationExpire: String(expires),
      VideoId: videoId,
      LibraryId: libraryId,
    },
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

type Env = Record<string, string | undefined>;

/**
 * On when `BUNNY_STREAM_API_KEY_SECRET` names the key's secret, with the library in
 * `BUNNY_STREAM_LIBRARY_ID` (the same variable media signing uses). Off (null) without it; `off`
 * says in the log what that means for the service.
 */
export async function createBunnyStream(
  secrets: Pick<SecretsService, 'get'>,
  env: Env = process.env,
  off = 'Uploads are off (no BUNNY_STREAM_API_KEY_SECRET): RequestUpload answers 503',
): Promise<BunnyStream | null> {
  const logger = new Logger('BunnyStream');
  const secret = env['BUNNY_STREAM_API_KEY_SECRET']?.trim() ?? '';
  const libraryId = env['BUNNY_STREAM_LIBRARY_ID']?.trim() ?? '';
  if (secret === '') {
    logger.warn(off);
    return null;
  }
  if (!SECRET.test(secret) || !LIBRARY.test(libraryId)) {
    throw new Error(
      'Bunny Stream needs BUNNY_STREAM_API_KEY_SECRET (a secret name) and a numeric BUNNY_STREAM_LIBRARY_ID',
    );
  }
  const key = (await secrets.get(secret)).trim();
  if (key === '') throw new Error(`Secret ${secret} is empty`);
  logger.log(`Bunny Stream on: library ${libraryId}`);
  return new BunnyStreamApi(libraryId, key);
}
