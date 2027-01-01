import { RefusedError } from '../config';
import type { BunnyMedia } from '../media';
import type { Dataset } from './types';

/**
 * Reads the private set's two JSON files, checking they have the shape the compiler gives the repository's set.
 * A problem names a field by its place (`stories[3].title isn't text`) and never quotes what is
 * there: these messages are logged.
 */
type Check = (value: unknown, at: string) => string[];

const text: Check = (v, at) =>
  typeof v === 'string' ? [] : [`${at} isn't text`];

const number: Check = (v, at) =>
  typeof v === 'number' && Number.isFinite(v) ? [] : [`${at} isn't a number`];

/** A whole number above 0, as the database asks of a file's size and length. */
const size: Check = (v, at) =>
  Number.isInteger(v) && (v as number) > 0
    ? []
    : [`${at} isn't a whole number above 0`];

const oneOf =
  (...allowed: (string | boolean)[]): Check =>
  (v, at) =>
    allowed.includes(v as string | boolean)
      ? []
      : [`${at} isn't one of ${allowed.join(', ')}`];

/** A clip's or image's id: a file's name in the folder and part of its title or path at Bunny. */
const MEDIA_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const mediaId: Check = (v, at) =>
  typeof v === 'string' && MEDIA_ID.test(v)
    ? []
    : [`${at} isn't 1 to 64 lowercase letters, digits and hyphens`];

const optional =
  (check: Check): Check =>
  (v, at) =>
    v === undefined ? [] : check(v, at);

const list =
  (item: Check): Check =>
  (v, at) =>
    Array.isArray(v)
      ? v.flatMap((x, i) => item(x, `${at}[${i}]`))
      : [`${at} isn't a list`];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const object =
  (fields: Record<string, Check>): Check =>
  (v, at) =>
    isObject(v)
      ? Object.entries(fields).flatMap(([name, check]) =>
          check(v[name], at ? `${at}.${name}` : name),
        )
      : [`${at || 'the file'} isn't an object`];

/** An object keyed by media id. */
const byMediaId =
  (item: Check): Check =>
  (v, at) =>
    isObject(v)
      ? Object.entries(v).flatMap(([id, x], i) => [
          ...mediaId(id, `${at}: key ${i + 1}`),
          ...item(x, `${at}: entry ${i + 1}`),
        ])
      : [`${at} isn't an object`];

const processing = optional(oneOf('processing', 'ready', 'failed'));

const STORY = object({
  id: text,
  slug: text,
  title: text,
  body: optional(text),
  bylineName: optional(text),
  submitter: text,
  format: oneOf('video', 'audio', 'written'),
  themes: list(text),
  media: optional(
    object({
      clip: mediaId,
      processing,
      placeholder: optional(text),
      transcript: optional(list(object({ startMs: number, text }))),
      captions: optional(object({ language: text, vtt: text })),
    }),
  ),
  image: optional(object({ file: mediaId, processing })),
  status: oneOf(
    'draft',
    'pending',
    'approved',
    'rejected',
    'sent_back',
    'editing',
  ),
  reviews: optional(
    list(
      object({
        decision: oneOf('approve', 'reject', 'request_changes'),
        feedback: optional(text),
      }),
    ),
  ),
  publishedDaysAgo: optional(number),
});

const DATASET = object({
  people: list(text),
  moderator: text,
  categories: list(object({ key: text, id: text, name: text })),
  themes: list(
    object({
      key: text,
      id: text,
      name: text,
      category: text,
      highlighted: optional(oneOf(true)),
    }),
  ),
  stories: list(STORY),
  testAccounts: list(text),
  newcomerAccounts: list(text),
});

const MEDIA = object({
  libraryId: optional(text),
  clips: byMediaId(
    object({
      kind: oneOf('video', 'audio'),
      videoId: text,
      thumbnailPath: optional(text),
      width: optional(size),
      height: optional(size),
      durationSeconds: size,
    }),
  ),
  images: byMediaId(object({ path: text, width: size, height: size })),
});

/**
 * The set's JSON file `name` as `T`, once its text is JSON of that shape. Refuses anything else
 * without quoting it: JSON.parse's own message holds a piece of the text.
 */
function parseAs<T>(check: Check, name: string, json: string): T {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new RefusedError(`${name} isn't valid JSON`);
  }
  const problems = check(value, '');
  if (problems.length > 0)
    throw new RefusedError(
      `${name} has the wrong shape:\n  ${problems.join('\n  ')}`,
    );
  return value as T;
}

export const parseDataset = (json: string) =>
  parseAs<Dataset>(DATASET, 'dataset.json', json);
export const parseMedia = (json: string) =>
  parseAs<BunnyMedia>(MEDIA, 'bunny-media.json', json);
