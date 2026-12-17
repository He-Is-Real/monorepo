import { Logger } from '@nestjs/common';
import { note, timedFetch, writeRetryLimit } from '@heisreal/logging/event';
import { MAX_TRIES } from '@heisreal/logging';
import type { SecretsService } from '@heisreal/secrets';

/**
 * A story's captions at Bunny Stream (TC13 to TC16, owner 2026-12-15). Bunny serves a video's
 * caption file at `https://<stream host>/<video id>/captions/<lang>.vtt` to anyone who has the
 * video id, with no token (its player can't sign caption requests: tried on dev, 14 and 15 December 2026). So the captions
 * live in our database (`storyFile.captions`, TC16) and are at Bunny ONLY while the story is
 * published:
 * - publishing (Approve, Show again, the site showing it again) uploads them, after deleting any
 *   other language Bunny lists;
 * - leaving published (Send back, Hide, Reject, Edit, the site hiding it) deletes every language
 *   Bunny lists;
 * - a transcript that arrives after an Admin's Approve anyway is uploaded at once;
 * - the nightly housekeeping run repairs anything a failed call left (TC15 B).
 * Each is done by the service that changed the story, in the same request, after the change is
 * saved (TC14 A: no service calls another). A failure never undoes the change: it is one ERROR
 * line (`event: "retry_limit"`, `then: "nightly_cleanup"`) and the nightly run repairs it.
 * Bunny's CDN cache is not purged (D51); how long a deleted caption file stays readable is
 * measured by apps/dev-seed/behavioural/story-transcript.developer.ts.
 *
 * Every call is timed (owner, TC13: "log the metrics - if this takes longer than 1 second then
 * we will need to consider a job"): `captions.*_ms` on the work's event, and `captions.slow` when
 * the whole change took over {@link SLOW_CAPTIONS_MS}.
 */
export const BUNNY_CAPTIONS = Symbol('BUNNY_CAPTIONS');

const API = 'https://video.bunnycdn.com';
const TIMEOUT_MS = 15_000;
/** The owner's threshold (TC13): over a second, a job is considered instead. */
export const SLOW_CAPTIONS_MS = 1000;
/** A captions language as the transcribe answer gives it: `en`, `pt`, `fil` (lower-case ISO 639). */
export const CAPTION_LANGUAGE = /^[a-z]{2,3}$/;
/**
 * A captions language as Bunny may list it, ours or not (`en`, `en-auto`, `pt-BR`): anything it
 * lists can be read by anyone, so all of it is listed and can be deleted.
 */
const LISTED_LANGUAGE = /^[A-Za-z0-9]{1,8}(-[A-Za-z0-9]{1,8}){0,4}$/;
/** Bunny's video ids are GUIDs; anything else never reaches a URL. */
const VIDEO_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A file's captions as `storyFile.captions` holds them (TC16). */
export interface StoredCaptions {
  /** Lower-case ISO 639: the captions' language at Bunny (`srclang`). */
  language: string;
  /** The WebVTT file. */
  vtt: string;
}

/** Bunny wouldn't do what we asked: a short code, and whether trying again may help. */
export class CaptionsCallFailed extends Error {
  override name = 'CaptionsCallFailed';
  constructor(
    readonly code:
      | 'key_unavailable'
      | 'bunny_refused'
      | 'bunny_unreachable'
      | 'bunny_error'
      | 'bunny_bad_reply'
      | 'bunny_video_gone',
  ) {
    super(code);
  }
  get retriable(): boolean {
    return this.code === 'bunny_unreachable';
  }
}

/** Bunny Stream's caption calls; an in-memory stand-in replaces it in the integration tests. */
export interface BunnyCaptions {
  /**
   * The languages of the captions Bunny has on the video (its video object's `captions`), or
   * null when Bunny has no such video.
   */
  listCaptions(videoId: string): Promise<string[] | null>;
  /**
   * Puts `vtt` on the video as its captions in `srclang`, named `label` in the player (Bunny's
   * "add caption", which replaces that language's captions).
   */
  addCaptions(
    videoId: string,
    srclang: string,
    label: string,
    vtt: string,
  ): Promise<void>;
  /** Deletes the video's captions in `srclang`; captions or a video already gone are fine. */
  deleteCaptions(videoId: string, srclang: string): Promise<void>;
}

/** The captions' name in the player: the language's English name (`English`), or its code. */
export function captionLabel(language: string): string {
  try {
    return (
      new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ??
      language
    );
  } catch {
    return language;
  }
}

export class BunnyCaptionsApi implements BunnyCaptions {
  constructor(
    private readonly libraryId: string,
    /** Read when a call needs it (a rotated key arrives without a restart where the caller allows). */
    private readonly key: () => Promise<string>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    let key: string;
    try {
      key = (await this.key()).trim();
    } catch {
      throw new CaptionsCallFailed('key_unavailable');
    }
    if (!key) throw new CaptionsCallFailed('key_unavailable');
    try {
      return await timedFetch('bunny', this.fetcher)(
        `${API}/library/${this.libraryId}/videos${path}`,
        {
          method,
          headers: {
            AccessKey: key,
            Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          // The library key goes to Bunny's API only, never on to wherever a redirect points.
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
    } catch {
      throw new CaptionsCallFailed('bunny_unreachable');
    }
  }

  private static fail(res: Response): never {
    if (res.status === 401 || res.status === 403) {
      throw new CaptionsCallFailed('bunny_refused');
    }
    if (res.status === 429 || res.status >= 500) {
      throw new CaptionsCallFailed('bunny_unreachable');
    }
    throw new CaptionsCallFailed('bunny_error');
  }

  async listCaptions(videoId: string): Promise<string[] | null> {
    if (!VIDEO_ID.test(videoId)) throw new CaptionsCallFailed('bunny_error');
    // https://docs.bunny.net/reference/video_getvideo: `captions: [{ srclang, label }]`.
    const res = await this.call('GET', `/${videoId}`);
    if (res.status === 404) return null;
    if (!res.ok) BunnyCaptionsApi.fail(res);
    const video = (await res.json().catch(() => null)) as {
      captions?: unknown;
    } | null;
    if (!video) throw new CaptionsCallFailed('bunny_bad_reply');
    const languages = captionLanguages(video.captions);
    if (!languages) throw new CaptionsCallFailed('bunny_bad_reply');
    return languages;
  }

  async addCaptions(
    videoId: string,
    srclang: string,
    label: string,
    vtt: string,
  ): Promise<void> {
    if (!VIDEO_ID.test(videoId) || !CAPTION_LANGUAGE.test(srclang)) {
      throw new CaptionsCallFailed('bunny_error');
    }
    // https://docs.bunny.net/reference/video_addcaption: the file as base64.
    const res = await this.call('POST', `/${videoId}/captions/${srclang}`, {
      srclang,
      label,
      captionsFile: Buffer.from(vtt, 'utf8').toString('base64'),
    });
    if (res.status === 404) throw new CaptionsCallFailed('bunny_video_gone');
    if (!res.ok) BunnyCaptionsApi.fail(res);
  }

  async deleteCaptions(videoId: string, srclang: string): Promise<void> {
    if (!VIDEO_ID.test(videoId) || !LISTED_LANGUAGE.test(srclang)) {
      throw new CaptionsCallFailed('bunny_error');
    }
    // https://docs.bunny.net/reference/video_deletecaption
    const res = await this.call('DELETE', `/${videoId}/captions/${srclang}`);
    if (res.status === 404) return;
    if (!res.ok) BunnyCaptionsApi.fail(res);
  }
}

/**
 * The caption languages in a Bunny video object's `captions`; none: empty. Null when it isn't
 * what Bunny documents: never taken for "no captions", which would leave them readable.
 */
export function captionLanguages(captions: unknown): string[] | null {
  if (captions === undefined || captions === null) return [];
  if (!Array.isArray(captions)) return null;
  const languages = captions.map(
    (c) => (c as { srclang?: unknown } | null)?.srclang,
  );
  return languages.every(
    (l): l is string => typeof l === 'string' && LISTED_LANGUAGE.test(l),
  )
    ? languages
    : null;
}

type Env = Record<string, string | undefined>;

/**
 * On when `BUNNY_STREAM_API_KEY_SECRET` names the library key's secret, with the library in
 * `BUNNY_STREAM_LIBRARY_ID` (the variables Bunny Stream's client reads); off (null) without it,
 * when captions wait for the nightly run (logged once at start-up). The key is read again once a
 * few minutes old, so a rotated key arrives without a redeploy.
 */
export function createBunnyCaptions(
  secrets: Pick<SecretsService, 'get'>,
  env: Env = process.env,
): BunnyCaptions | null {
  const secret = env['BUNNY_STREAM_API_KEY_SECRET']?.trim() ?? '';
  const libraryId = env['BUNNY_STREAM_LIBRARY_ID']?.trim() ?? '';
  if (secret === '') {
    new Logger('BunnyCaptions').warn(
      'Captions at Bunny are off (no BUNNY_STREAM_API_KEY_SECRET): the nightly run puts them right',
    );
    return null;
  }
  if (
    !/^[A-Za-z0-9_-]{1,255}$/.test(secret) ||
    !/^[0-9]{1,12}$/.test(libraryId)
  ) {
    throw new Error(
      'Captions need BUNNY_STREAM_API_KEY_SECRET (a secret name) and a numeric BUNNY_STREAM_LIBRARY_ID',
    );
  }
  return new BunnyCaptionsApi(libraryId, () =>
    secrets.get(secret, 'latest', { maxAgeMs: 5 * 60_000 }),
  );
}

/**
 * What should be at Bunny for one video: `captions` (upload them, and no other language), or
 * null (nothing: the story isn't published, or its file has no captions yet).
 */
export interface CaptionsWanted {
  videoId: string;
  captions: StoredCaptions | null;
}

/** Why the change was made, for the logs. */
export type CaptionsReason =
  'moderation' | 'edit' | 'transcript' | 'media_job' | 'nightly';

/** What {@link syncCaptions} did: the `captions` fields of the work's event (ids and counts only). */
export interface CaptionsReport {
  reason: CaptionsReason;
  video_id: string;
  /** `published`: captions wanted at Bunny; `unpublished`: none. */
  want: 'published' | 'unpublished';
  /** The languages Bunny listed before the change. */
  listed: string[];
  deleted: string[];
  uploaded?: string;
  list_ms?: number;
  delete_ms?: number;
  upload_ms?: number;
  /** The whole change, every try included. */
  duration_ms: number;
  /** Over {@link SLOW_CAPTIONS_MS}: the owner then considers a job (TC13). */
  slow: boolean;
  outcome: 'ok' | 'unchanged' | 'video_gone' | 'failed';
  failure_code?: string;
  /** Set when the story couldn't be read (`db_unavailable`) and deleting its captions failed too. */
  delete_failure_code?: string;
  tries: number;
}

/**
 * Makes Bunny's captions on one video what `wanted` says (idempotent): lists them, deletes every
 * language not wanted, and uploads the wanted captions (always, or only when Bunny lacks that
 * language: `upload: 'if_missing'`, the nightly run's). A call that can't reach Bunny is tried
 * up to MAX_TRIES times in all (the retries rule); a refusal isn't tried again. Never throws:
 * the report says how it went.
 */
export async function syncCaptions(
  bunny: BunnyCaptions,
  wanted: CaptionsWanted,
  {
    reason,
    upload = 'always',
    now = () => performance.now(),
  }: {
    reason: CaptionsReason;
    upload?: 'always' | 'if_missing';
    now?: () => number;
  },
): Promise<CaptionsReport> {
  const started = now();
  const report: CaptionsReport = {
    reason,
    video_id: wanted.videoId,
    want: wanted.captions ? 'published' : 'unpublished',
    listed: [],
    deleted: [],
    duration_ms: 0,
    slow: false,
    outcome: 'ok',
    tries: 0,
  };
  const timed = async <T>(
    field: 'list_ms' | 'delete_ms' | 'upload_ms',
    work: () => Promise<T>,
  ): Promise<T> => {
    const t0 = now();
    try {
      return await tryAgain(work, (n) => (report.tries += n));
    } finally {
      report[field] = Math.round((report[field] ?? 0) + now() - t0);
    }
  };
  try {
    const listed = await timed('list_ms', () =>
      bunny.listCaptions(wanted.videoId),
    );
    if (listed === null) {
      report.outcome = 'video_gone';
    } else {
      report.listed = listed;
      const keep = wanted.captions?.language;
      for (const lang of listed.filter((l) => l !== keep)) {
        await timed('delete_ms', () =>
          bunny.deleteCaptions(wanted.videoId, lang),
        );
        report.deleted.push(lang);
      }
      const c = wanted.captions;
      if (c && (upload === 'always' || !listed.includes(c.language))) {
        await timed('upload_ms', () =>
          bunny.addCaptions(
            wanted.videoId,
            c.language,
            captionLabel(c.language),
            c.vtt,
          ),
        );
        report.uploaded = c.language;
      }
      if (!report.deleted.length && !report.uploaded) {
        report.outcome = 'unchanged';
      }
    }
  } catch (err) {
    report.outcome = 'failed';
    report.failure_code =
      err instanceof CaptionsCallFailed ? err.code : 'error';
  }
  report.duration_ms = Math.round(now() - started);
  report.slow = report.duration_ms > SLOW_CAPTIONS_MS;
  return report;
}

/** Runs `work` up to MAX_TRIES times while it fails with a retriable error; counts the tries. */
async function tryAgain<T>(
  work: () => Promise<T>,
  count: (n: number) => void,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    count(1);
    try {
      return await work();
    } catch (err) {
      const retriable =
        err instanceof CaptionsCallFailed ? err.retriable : false;
      if (!retriable || attempt >= MAX_TRIES) throw err;
    }
  }
}

/**
 * Records a {@link syncCaptions} report: `captions` on the work's event (or a line of its own
 * outside one), and on failure the one shared ERROR line, `then: nightly_cleanup` (TC15 B: an
 * error that alerts; the nightly run repairs it).
 */
export function recordCaptions(report: CaptionsReport): void {
  note(
    { captions: report },
    {
      severity: report.outcome === 'failed' || report.slow ? 'WARNING' : 'INFO',
      message: `Captions ${report.want} at Bunny: ${report.outcome} in ${report.duration_ms} ms`,
    },
  );
  if (report.outcome === 'failed') {
    writeRetryLimit({
      what: 'captions_at_bunny',
      id: report.video_id,
      tries: report.tries,
      then: 'nightly_cleanup',
    });
  }
}
