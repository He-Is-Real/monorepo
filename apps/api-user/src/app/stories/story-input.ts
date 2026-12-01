import { BadRequestException } from '@nestjs/common';
import { STORY_CEILINGS, trimmedTextLength } from '@heisreal/database';

/**
 * Validation of the story commands' bodies (components.yaml `CreateDraftStory`, `StoryPatch`)
 * against the hard ceilings; the store then checks the settings' limits. The database checks
 * both (schema-04-stories.surql, `story`, `story_text_limits`); this answers `400` with field errors first. Errors never echo what was sent (it could be testimony text).
 */

export const FORMATS = ['video', 'audio', 'written'] as const;
export type Format = (typeof FORMATS)[number];

/** The editable fields, as the database names them. `null` = clear it (NONE). */
export interface StoryFields {
  title?: string;
  description?: string;
  body?: string | null;
  bylineName?: string | null;
  /** Theme ids (`theme:<id>`), in the person's order. */
  themeIds?: string[];
  /**
   * EditStory only (M2 plan PR 10): `null` removes the story's image. Only RequestUpload puts an
   * image on a story.
   */
  image?: null;
}

export interface CreateInput extends StoryFields {
  title: string;
  primaryFormat: Format;
}

interface FieldError {
  pointer: string;
  message: string;
}

const LIMITS = {
  title: 140,
  description: 5000,
  bylineName: 80,
} as const;
const THEME_ID = /^[0-9A-Za-z_]{1,40}$/;
const length = (s: string) => [...s].length;

function fail(errors: FieldError[]): never {
  throw new BadRequestException({
    code: 'validation_failed',
    message: 'The story has fields that aren’t valid',
    errors,
  });
}

function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fail([{ pointer: '', message: 'a JSON object' }]);
  }
  return body as Record<string, unknown>;
}

/** A field's value as stored, or {@link INVALID}. */
const INVALID = Symbol('invalid');
type Read<T> = (value: unknown) => T | typeof INVALID;
type FieldReaders = {
  [K in Exclude<keyof StoryFields, 'image'>]-?: {
    read: Read<StoryFields[K]>;
    message: string;
  };
};

/** Each editable field: how its value is checked and stored, and the error when it isn't valid. */
const FIELD_READERS: FieldReaders = {
  title: {
    read: (t) =>
      typeof t === 'string' && t.trim() && length(t.trim()) <= LIMITS.title
        ? t.trim()
        : INVALID,
    message: `1–${LIMITS.title} characters`,
  },
  description: {
    read: (d) =>
      typeof d === 'string' && length(d) <= LIMITS.description
        ? d.trim()
        : INVALID,
    message: `at most ${LIMITS.description} characters`,
  },
  body: {
    read: (t) => {
      if (t === null) return null;
      return typeof t === 'string' && length(t) <= STORY_CEILINGS.textLength
        ? t
        : INVALID;
    },
    message: `at most ${STORY_CEILINGS.textLength} characters`,
  },
  bylineName: {
    read: (n) => {
      if (n === null) return null;
      if (typeof n !== 'string' || length(n.trim()) > LIMITS.bylineName)
        return INVALID;
      return n.trim() || null; // blank = anonymous
    },
    message: `a name of at most ${LIMITS.bylineName} characters, or null`,
  },
  themeIds: {
    read: (themes) =>
      Array.isArray(themes) &&
      themes.length <= STORY_CEILINGS.themes &&
      themes.every((t) => typeof t === 'string' && THEME_ID.test(t)) &&
      new Set(themes).size === themes.length
        ? (themes as string[])
        : INVALID,
    message: `at most ${STORY_CEILINGS.themes} different theme ids`,
  },
};

function fields(
  b: Record<string, unknown>,
  allowed: readonly string[],
  errors: FieldError[],
): StoryFields {
  for (const key of Object.keys(b)) {
    if (!allowed.includes(key)) {
      errors.push({ pointer: `/${key}`, message: 'not a field you can set' });
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, { read, message }] of Object.entries(FIELD_READERS)) {
    if (!(key in b)) continue;
    const value = (read as Read<unknown>)(b[key]);
    if (value === INVALID) errors.push({ pointer: `/${key}`, message });
    else out[key] = value;
  }
  return out as StoryFields;
}

/** CreateDraftStory's body. A written story needs its text from the start. */
export function parseCreate(body: unknown): CreateInput {
  const b = asObject(body);
  const errors: FieldError[] = [];
  const f = fields(
    b,
    ['title', 'description', 'body', 'bylineName', 'primaryFormat', 'themeIds'],
    errors,
  );
  const format = b['primaryFormat'];
  if (!(FORMATS as readonly unknown[]).includes(format)) {
    errors.push({ pointer: '/primaryFormat', message: FORMATS.join(', ') });
  }
  if (!('title' in b)) errors.push({ pointer: '/title', message: 'required' });
  if (format === 'written' && !trimmedTextLength(f.body ?? '')) {
    errors.push({
      pointer: '/body',
      message: 'a written story needs its text',
    });
  }
  if (errors.length) fail(errors);
  return { ...f, title: f.title as string, primaryFormat: format as Format };
}

/** EditStory's JSON Merge Patch (never the status or the format). */
export function parsePatch(body: unknown): StoryFields {
  const b = asObject(body);
  const errors: FieldError[] = [];
  const f = fields(
    b,
    ['title', 'description', 'body', 'bylineName', 'themeIds', 'image'],
    errors,
  );
  if ('image' in b) {
    if (b['image'] === null) f.image = null;
    else
      errors.push({ pointer: '/image', message: 'null (removes the picture)' });
  }
  if (errors.length) fail(errors);
  return f;
}

/**
 * SubmitStory's optional body (plan 4e): `socialMediaSharingConsent`, the version of the social
 * media sharing consent the page showed beside the ticked box at the end of the upload. No body,
 * or `{}`: the submission leaves the story's choice as it is (it can't be taken back).
 */
export interface SubmitInput {
  socialMediaSharingConsent?: { version: number };
}

export function parseSubmit(body: unknown): SubmitInput {
  if (body === undefined || body === null) return {};
  const b = asObject(body);
  const errors: FieldError[] = [];
  for (const key of Object.keys(b)) {
    if (key !== 'socialMediaSharingConsent') {
      errors.push({
        pointer: `/${key}`,
        message: 'not a field of this command',
      });
    }
  }
  const share = b['socialMediaSharingConsent'];
  if (share === undefined) {
    if (errors.length) fail(errors);
    return {};
  }
  const version = readShare(share, errors);
  if (errors.length) fail(errors);
  return { socialMediaSharingConsent: { version: version as number } };
}

/** `socialMediaSharingConsent`: `{ version }`, the version shown beside the ticked box. */
function readShare(share: unknown, errors: FieldError[]): unknown {
  const s =
    share && typeof share === 'object' && !Array.isArray(share)
      ? (share as Record<string, unknown>)
      : null;
  if (!s) {
    errors.push({
      pointer: '/socialMediaSharingConsent',
      message: 'the version of the social media sharing consent shown',
    });
    return undefined;
  }
  for (const key of Object.keys(s)) {
    if (key !== 'version') {
      errors.push({
        pointer: `/socialMediaSharingConsent/${key}`,
        message: 'not a field of this command',
      });
    }
  }
  const version = s['version'];
  if (!(
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 0
  )) {
    errors.push({
      pointer: '/socialMediaSharingConsent/version',
      message: 'the version number shown',
    });
  }
  return version;
}

/** Over the settings' limits: text too long (`400`). */
export function overLimit(errors: FieldError[]): never {
  throw new BadRequestException({
    code: 'validation_failed',
    message: 'The story is over the limits',
    errors,
  });
}

/**
 * A theme that doesn't exist (any more): an admin deleted it while the person was choosing
 * (themes plan v3). `400` `themes_changed`; the share form reloads the themes.
 */
export function themesChanged(): BadRequestException {
  return new BadRequestException({
    code: 'themes_changed',
    message: 'Themes have changed, please choose again',
    errors: [{ pointer: '/themeIds', message: 'a theme that doesn’t exist' }],
  });
}

/** A written story's text can't be emptied (it needs its text). */
export function textRequired(): never {
  fail([{ pointer: '/body', message: 'a written story needs its text' }]);
}

/** `If-Match: "<version>"`: the version, or undefined when missing. */
export function parseIfMatch(
  header: string | undefined,
): number | undefined | 'invalid' {
  if (header === undefined || header.trim() === '') return undefined;
  const m = /^"([1-9]\d{0,8})"$/.exec(header.trim());
  return m ? Number(m[1]) : 'invalid';
}

/**
 * The story's slug: words from its title and a random suffix that stays for its whole life, so
 * the slug follows the title while it's a draft and is unique (`story_slug` index).
 */
export function slugFor(title: string, suffix: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return words ? `${words}-${suffix}` : `story-${suffix}`;
}

/** The suffix of an existing slug (its last segment). */
export const slugSuffix = (slug: string) =>
  slug.slice(slug.lastIndexOf('-') + 1);
