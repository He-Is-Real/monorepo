'use client';

import {
  type Account,
  type Agreement,
  type ApiUser,
  type ApiUserResponse,
  ApiUserUnavailable,
  newIdempotencyKey,
} from '@/lib/api-user';
import type { ThemeCategory, ThemeRef } from '@/lib/browse';
import type { PublicStory } from '@/lib/public-stories';
import type { UnusableReason } from './media-file';

/**
 * The submit flow's calls to api-user (api-user.yaml), through web's one api-user client
 * (src/lib/api-user.ts, browser only).
 */

/** The editable fields of a draft, as the flow holds them (strings, never null). */
export interface StoryFields {
  title: string;
  /** The story's one text: optional for a video or audio story. */
  body: string;
  /** The optional first name; empty = "Anonymous". */
  bylineName: string;
  /** The chosen themes' ids. */
  themeIds: string[];
}

export const EMPTY_FIELDS: StoryFields = {
  title: '',
  body: '',
  bylineName: '',
  themeIds: [],
};

export type { Theme, ThemeCategory, ThemeRef } from '@/lib/browse';

export type StoryFormat = 'video' | 'audio' | 'written';

/** The contract's `StoryMine`, the parts the flow uses. */
export interface MyStory {
  id: string;
  version: number;
  status: string;
  title: string;
  body: string | null;
  bylineName: string | null;
  primaryFormat: StoryFormat;
  /**
   * A video or audio story's file, once one was uploaded to it (M2 plan PR 7). Read one at a time
   * (GetStory), its player and thumbnail links are the person's own preview, signed for an hour
   * once Bunny has processed it (M3 plan PR 2); null before, and always in the list.
   */
  media: OwnMedia[];
  /** A written story's image or an audio story's picture (M2 plan PR 10), signed for its owner. */
  image: StoryPicture | null;
  /** Its file's transcript, on GetStory only (REQ-TRN-026); null when it has none. */
  transcript?: PublicStory['transcript'];
  themes: ThemeRef[];
  submittedAt: string | null;
  approvedAt?: string | null;
  updatedAt: string;
  /** Plan 4e: the social media sharing consent ticked for this story, or null. */
  socialMediaSharingConsent?: Agreement | null;
  /**
   * Part 1a: `unusable` while its video or audio file can't be used (Bunny failed it for good, or it
   * is too big or too long);
   * api-user works it out from the file, so it is null again once a new one is on it.
   */
  mediaProblem?: 'unusable' | null;
  /**
   * Part 1a: which file couldn't be used, `recording` or `picture` (an audio story's picture
   * video), while the story is sent back: by the system for that file, or by a moderator with that
   * file still on it (RM3); null otherwise.
   */
  unusableFile?: 'recording' | 'picture' | null;
  /** Why it couldn't be used, while `unusableFile` says which file it was. */
  unusableReason?: UnusableReason;
}

/** The contract's `MediaPlayback` as api-user gives the person their own file. */
export interface OwnMedia {
  format: 'video' | 'audio';
  playbackUrl?: string | null;
  thumbnailUrl?: string | null;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  processing: string | null;
}

/** The contract's `StoryMineImage`: the person's own picture on their draft. */
export interface StoryPicture {
  url: string | null;
  width: number;
  height: number;
  /** Its file's path at the server: what tells two pictures apart (`expectedImage`). */
  path: string;
  /** Whether its file arrived (api-user checks the storage); null where it isn't checked. */
  uploaded: boolean | null;
}

/**
 * A story title's most characters: the contract's `maxLength`, which api-user and the database
 * enforce too. The page's one copy of it, for the title field and its counter.
 */
export const TITLE_MAX = 140;

/**
 * A title's length as api-user (`[...s].length`) and the database (`string::len`) count it: in
 * characters (Unicode code points), so an emoji is one. A field's `maxLength` counts UTF-16
 * units instead, two for an emoji, and stopped a title of emoji at 70.
 */
export const titleLength = (title: string) => [...title].length;

/** The contract's `SubmissionLimits`: the admin's settings and the person's own. */
export interface SubmissionLimits {
  storyText: { min: number; max: number };
  themes: { min: number; max: number };
  openDrafts: { max: number | null; open: number };
  /** Submissions for review per rolling 7 days, and how many they made in the last 7. */
  submissions: {
    per7Days: number | null;
    usedIn7Days: number;
    nextAvailableAt: string | null;
  };
  /**
   * Video and audio files: one file's size and length, and new uploads per hour/7 days
   * (pictures never count).
   */
  uploads: {
    videoMaxBytes: number;
    audioMaxBytes: number;
    maxDurationSeconds: number;
    /** One picture's file, as this page prepares it (the setting; the same for everyone). */
    imageMaxBytes: number;
    /** null: no hourly limit (an Admin). */
    perHour: number | null;
    per7Days: number | null;
    usedIn7Days: number;
    nextAvailableAt: string | null;
  };
}

/**
 * The contract's `UploadTarget`: a TUS upload link for the draft's own video, or an image's
 * presigned PUT (M2 plan PR 10). Its `headers` (Bunny's signature for that one file, not a
 * person's token) are `signed` here, so web's rule against touching `.headers` keeps meaning
 * request headers.
 */
export interface UploadTarget {
  id: string;
  version: number;
  provider: 'bunny_tus' | 'bunny_s3';
  uploadUrl: string;
  method: 'POST' | 'PUT';
  signed: Record<string, string>;
  expiresAt: string;
  /** An image's path, now the story's picture (`bunny_s3` only). */
  path?: string;
}

/** The contract's `UploadUrlRequest`. */
export interface UploadRequest {
  format: 'video' | 'audio' | 'image';
  contentType: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  resume?: boolean;
  /** Images: the WebP's real pixel size. */
  width?: number;
  height?: number;
  /** Images: the path of the picture the page showed (null: none); `409 image_changed` if not the story's. */
  expectedImage?: string | null;
}

/** The contract's `SubmitStory.socialMediaSharingConsent`: the version shown beside the ticked box. */
export interface SocialMediaSharing {
  version: number;
}

export interface CommandResult {
  id: string;
  version: number;
}

/** The fields as the server stores them: title and first name trimmed, a blank body = none. */
export function normalise(f: StoryFields): StoryFields {
  return {
    title: f.title.trim(),
    body: f.body.trim() ? f.body : '',
    bylineName: f.bylineName.trim(),
    themeIds: [...f.themeIds],
  };
}

export function fieldsOf(story: MyStory): StoryFields {
  return normalise({
    title: story.title,
    body: story.body ?? '',
    bylineName: story.bylineName ?? '',
    themeIds: story.themes.map((t) => t.id),
  });
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export const sameField = (
  a: StoryFields,
  b: StoryFields,
  k: keyof StoryFields,
) => same(a[k], b[k]);

/** The fields where `local` differs from `saved`, as a merge patch. */
export function mergePatch(
  local: StoryFields,
  saved: StoryFields,
): Record<string, unknown> {
  const n = normalise(local);
  const patch: Record<string, unknown> = {};
  for (const k of Object.keys(n) as (keyof StoryFields)[]) {
    if (sameField(n, saved, k)) continue;
    patch[k] = k === 'bylineName' || k === 'body' ? n[k] || null : n[k];
  }
  return patch;
}

/** The contract's `StoryStatus`. */
const STATUSES = ['editing', 'pending', 'approved', 'hidden', 'rejected'];
const FORMATS: StoryFormat[] = ['video', 'audio', 'written'];
const isText = (v: unknown) => typeof v === 'string';
const isTextOrNull = (v: unknown) => v === null || isText(v);
const isVersion = (v: unknown) => Number.isInteger(v) && (v as number) > 0;

/**
 * Whether `data` is story `id` as the contract's `StoryMine` gives it: what the flow decides by or
 * puts in place of the person's words. Anything else it has, or leaves out, is fine (web and the
 * API deploy at different times).
 */
function isMyStory(data: unknown, id: string): data is MyStory {
  const s = (data && typeof data === 'object' ? data : {}) as {
    [K in keyof MyStory]?: unknown;
  };
  return (
    s.id === id &&
    isVersion(s.version) &&
    STATUSES.includes(s.status as string) &&
    FORMATS.includes(s.primaryFormat as StoryFormat) &&
    isText(s.title) &&
    isTextOrNull(s.body) &&
    isTextOrNull(s.bylineName) &&
    Array.isArray(s.themes) &&
    s.themes.every((t) => isText(t?.id)) &&
    (!s.image || isText((s.image as Partial<StoryPicture>).path))
  );
}

/**
 * GetStory: the person's own story `id`. The one read of it, since words kept in the tab go or are
 * replaced by what it says: a success that isn't that story (a proxy or a deployment gone wrong)
 * says nothing about it, so it counts as no usable answer, like {@link commandResult}.
 */
export async function readMyStory(api: ApiUser, id: string): Promise<MyStory> {
  const { data } = await api.get<unknown>(
    `/v1/account/stories/${encodeURIComponent(id)}`,
  );
  if (!isMyStory(data, id))
    throw new ApiUserUnavailable('api-user answered without the story');
  return data;
}

/**
 * A command's `{ id, version }`, for the story it was about (`id`; none when it makes one). A
 * success without them (an empty or unexpected body, another story's) says
 * nothing about what was done, so it counts as no answer (Codex #118 round 4): callers keep
 * their Idempotency-Key, body and the copy on this device, and try again.
 */
export function commandResult(
  res: ApiUserResponse<CommandResult>,
  id?: string,
): CommandResult {
  const d = res.data as Partial<CommandResult> | undefined;
  if (
    !d ||
    typeof d !== 'object' ||
    typeof d.id !== 'string' ||
    !d.id ||
    (id !== undefined && d.id !== id) ||
    !isVersion(d.version)
  ) {
    throw new ApiUserUnavailable('api-user answered without the result');
  }
  return { id: d.id, version: d.version as number };
}

/** The TUS creation headers api-user.yaml requires; without any of them Bunny refuses it. */
const BUNNY_HEADERS: Record<UploadTarget['provider'], string[]> = {
  bunny_tus: [
    'AuthorizationSignature',
    'AuthorizationExpire',
    'VideoId',
    'LibraryId',
  ],
  bunny_s3: ['Content-Type', 'If-None-Match'],
};
const METHODS = { bunny_tus: 'POST', bunny_s3: 'PUT' } as const;

type TargetFields = Partial<Omit<UploadTarget, 'signed'>>;

/** The answer names the story, its version, and a link of a known kind with when it expires. */
function usableLink(
  d: TargetFields,
): d is TargetFields &
  Pick<UploadTarget, 'id' | 'provider' | 'method' | 'expiresAt'> {
  const link = (u: unknown) => {
    try {
      return typeof u === 'string' && !!new URL(u);
    } catch {
      return false;
    }
  };
  return (
    typeof d.id === 'string' &&
    !!d.id &&
    Number.isInteger(d.version) &&
    (d.provider === 'bunny_tus' || d.provider === 'bunny_s3') &&
    link(d.uploadUrl) &&
    d.method === METHODS[d.provider] &&
    typeof d.expiresAt === 'string' &&
    !Number.isNaN(Date.parse(d.expiresAt))
  );
}

/** Every header the provider needs is there, every header is text, and a storage upload has its path. */
function usableHeaders(
  d: Pick<UploadTarget, 'provider'> & TargetFields,
  signed: Record<string, unknown>,
): boolean {
  return (
    BUNNY_HEADERS[d.provider].every(
      (h) => typeof signed[h] === 'string' && !!signed[h],
    ) &&
    Object.values(signed).every((v) => typeof v === 'string') &&
    (d.provider !== 'bunny_s3' || (typeof d.path === 'string' && !!d.path))
  );
}

/**
 * RequestUpload's whole `UploadTarget`. A success without a usable link (an empty body, `{}`, a
 * field missing) may still have made the grant, so like {@link commandResult} it counts as no
 * answer (Codex #133 round 2): the caller keeps its Idempotency-Key, version and body.
 */
function uploadTarget(data: unknown): UploadTarget {
  const { headers, ...d } = (
    data && typeof data === 'object' ? data : {}
  ) as TargetFields & { headers?: Record<string, unknown> };
  const signed = headers && typeof headers === 'object' ? headers : {};
  if (!usableLink(d) || !usableHeaders(d, signed)) {
    throw new ApiUserUnavailable('api-user answered without the upload link');
  }
  return {
    id: d.id,
    version: d.version as number,
    provider: d.provider,
    uploadUrl: d.uploadUrl as string,
    method: d.method,
    signed: signed as Record<string, string>,
    expiresAt: d.expiresAt,
    ...(d.provider === 'bunny_s3' ? { path: d.path } : {}),
  };
}

/** The most pages of the person's stories read for the draft list (as My submissions). */
const MAX_PAGES = 10;

export function shareApi(api: ApiUser) {
  return {
    /** The person's account: where they stand with the terms and the testimony consent. */
    account: async () => {
      const { data } = await api.get<Account>('/v1/account');
      if (!data?.termsOfUse || !data.testimonyConsent)
        throw new ApiUserUnavailable('api-user answered without the account');
      return data;
    },
    limits: async () =>
      (await api.get<SubmissionLimits>('/v1/account/limits'))
        .data as SubmissionLimits,
    themes: async () =>
      ((await api.get<{ data: ThemeCategory[] }>('/v1/themes')).data?.data ??
        []) as ThemeCategory[],
    // Drafts are the stories being edited that were never sent (Story states): a story sent back
    // or taken down with Edit is continued from My submissions instead, so it follows the pages
    // (as My submissions does, up to 10 of 50) and filters after, so those never hide a draft.
    openDrafts: async () => {
      const editing: MyStory[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const query: string = cursor
          ? `&cursor=${encodeURIComponent(cursor)}`
          : '';
        const { data } = await api.get<{
          data: MyStory[];
          nextCursor?: string | null;
        }>(`/v1/account/stories?status=editing&limit=50${query}`);
        editing.push(...(data?.data ?? []));
        cursor = data?.nextCursor ?? null;
        if (!cursor) break;
      }
      return editing.filter((s) => !s.submittedAt);
    },
    story: (id: string) => readMyStory(api, id),
    create: async (
      fields: StoryFields,
      idempotencyKey: string,
      format: StoryFormat = 'written',
      signal?: AbortSignal,
    ) => {
      const n = normalise(fields);
      return commandResult(
        await api.command<CommandResult>('/v1/stories', {
          method: 'POST',
          body: {
            title: n.title,
            primaryFormat: format,
            // A video or audio story's body is optional: left out until it has some.
            body: n.body || undefined,
            bylineName: n.bylineName || null,
            themeIds: n.themeIds,
          },
          idempotencyKey,
          signal,
        }),
      );
    },
    edit: async (
      id: string,
      version: number,
      patch: Record<string, unknown>,
      signal?: AbortSignal,
    ) =>
      commandResult(
        await api.command<CommandResult>(
          `/v1/stories/${encodeURIComponent(id)}`,
          { method: 'PATCH', body: patch, version, mergePatch: true, signal },
        ),
        id,
      ),
    /**
     * RequestUpload (M2 plan PR 7): a TUS link for the draft's video (a new one, or `resume`), or
     * (PR 10) a presigned PUT for its picture.
     * A new one counts against the person's upload limits, so a retry after a lost answer sends
     * the same Idempotency-Key, version and body, and gets the same video back.
     */
    uploadUrl: async (
      id: string,
      version: number,
      request: UploadRequest,
      idempotencyKey = newIdempotencyKey(),
    ): Promise<UploadTarget> => {
      const res = await api.command<unknown>(
        `/v1/stories/${encodeURIComponent(id)}/upload-url`,
        { method: 'POST', body: request, version, idempotencyKey },
      );
      return uploadTarget(res.data);
    },
    /**
     * SubmitStory. `share` (plan 4e): the social media sharing box ticked on Review, with the
     * version shown: recorded with the submission in the same write, so a replay of the same key
     * and body resolves both at once.
     */
    submit: async (
      id: string,
      version: number,
      idempotencyKey: string,
      share?: SocialMediaSharing,
    ) =>
      commandResult(
        await api.command<CommandResult>(
          `/v1/stories/${encodeURIComponent(id)}/submit`,
          {
            method: 'POST',
            version,
            idempotencyKey,
            ...(share ? { body: { socialMediaSharingConsent: share } } : {}),
          },
        ),
        id,
      ),
  };
}

export type ShareApi = ReturnType<typeof shareApi>;
