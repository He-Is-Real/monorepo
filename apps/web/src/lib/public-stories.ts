import { cache } from 'react';
import { apiPublicReadUrl, WEBSITE_KEY_HEADER, websiteKey } from './config';
import { outgoingTraceparent } from './trace-context';
import { restartingSecondsOf } from './restarting';

// web reads stories from api-public-read only, server-side, with nothing from the
// visitor's request (no cookies, no headers; only the page's own `traceparent`, LG-16 A): every visitor gets the same page.

/** `MediaPlayback` in libs/contracts/openapi/components.yaml: real pixel sizes. */
export interface MediaPlayback {
  format: 'video' | 'audio';
  playbackUrl: string | null;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  captionsUrl: string | null;
  durationSeconds: number | null;
}

/** `StoryImage`: a written story's image; readers show `IMAGE_ALT` for it. */
export interface StoryImage {
  url: string | null;
  width: number;
  height: number;
}

/** `TranscriptParagraph`: one paragraph of a file's transcript (TC1). */
export interface TranscriptParagraph {
  /** Where it starts, in whole milliseconds from the start of the file. */
  startMs: number;
  text: string;
}

/** `StoryPublic` in libs/contracts/openapi/components.yaml. */
export interface PublicStory {
  id: string;
  slug: string;
  title: string;
  description: string;
  body: string | null;
  bylineName: string | null;
  primaryFormat: 'video' | 'audio' | 'written';
  media: MediaPlayback[];
  image: StoryImage | null;
  /** The transcript of the file the story uses (TC3); `null` when none. */
  transcript?: TranscriptParagraph[] | null;
  themes: { id: string; name: string }[];
  publishedAt: string;
  version: number;
}

export type StoryResult =
  { kind: 'story'; story: PublicStory } | { kind: 'not_found' };

/**
 * api-public-read couldn't be reached or answered unexpectedly: show a friendly error. With
 * `restartingSeconds`, it answered `503 service_restarting` (the database is restarting): show
 * the restarting message with that estimate instead.
 */
export class StoriesUnavailableError extends Error {
  constructor(
    reason: string,
    readonly restartingSeconds?: number,
  ) {
    super(`api-public-read is unavailable: ${reason}`);
    this.name = 'StoriesUnavailableError';
  }
}

/** A failed answer as a StoriesUnavailableError, noting a restart's estimate if it says so. */
export async function unavailableFrom(
  res: Response,
): Promise<StoriesUnavailableError> {
  const seconds = await restartingSecondsOf(res);
  return new StoriesUnavailableError(
    seconds === undefined ? `status ${res.status}` : 'restarting',
    seconds,
  );
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A cold api-public-read (scaled to zero, connecting to the database) can take a few seconds. */
const TIMEOUT_MS = 10_000;

function isImage(value: unknown): boolean {
  const i = value as Partial<StoryImage> | null | undefined;
  return (
    i === null ||
    i === undefined ||
    (typeof i.width === 'number' && typeof i.height === 'number')
  );
}

function isTranscript(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (p: Partial<TranscriptParagraph> | null) =>
          typeof p?.startMs === 'number' && typeof p.text === 'string',
      ))
  );
}

function isPublicStory(value: unknown): value is PublicStory {
  const s = value as Partial<PublicStory> | null;
  return (
    !!s &&
    typeof s.slug === 'string' &&
    typeof s.title === 'string' &&
    typeof s.description === 'string' &&
    Array.isArray(s.themes) &&
    (s.media === undefined || Array.isArray(s.media)) &&
    isImage(s.image) &&
    isTranscript(s.transcript) &&
    typeof s.publishedAt === 'string'
  );
}

/**
 * `GET /v1/stories/{slug}`. Read once per request (React's `cache`), so the page and its
 * metadata see the same answer; never kept between requests (`no-store`).
 */
export const getPublicStory = cache(readPublicStory);

async function readPublicStory(slug: string): Promise<StoryResult> {
  if (!SLUG.test(slug) || slug.length > 200) return { kind: 'not_found' };
  let res: Response;
  try {
    res = await fetch(`${apiPublicReadUrl()}/v1/stories/${slug}`, {
      headers: {
        accept: 'application/json',
        // web's calls share the website's allowance at api-public-read.
        [WEBSITE_KEY_HEADER]: websiteKey(),
        // Only the page's trace, so api-public-read continues it (LG-16 A); nothing of the visitor's.
        traceparent: outgoingTraceparent(),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new StoriesUnavailableError(
      err instanceof Error ? err.name : 'network error',
    );
  }
  if (res.status === 404) return { kind: 'not_found' };
  if (!res.ok) throw await unavailableFrom(res);
  const body: unknown = await res.json().catch(() => undefined);
  if (!isPublicStory(body))
    throw new StoriesUnavailableError('unexpected response');
  return { kind: 'story', story: body };
}
