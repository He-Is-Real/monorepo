import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { type FieldError, ProblemException } from '@heisreal/http';
import { checkStoryFilters, type StoryFormat } from '@heisreal/story-filters';
import { CborCodec } from 'surrealdb';

// `GET /v1/stories` parameters (api-public-read.yaml, browseStories). Every one is bounded, and
// unknown or repeated parameters are refused: fewer cache keys, no silent typos. Errors never
// echo what was sent. Values only ever reach SurrealQL as bound parameters.

export type Sort = 'latest' | 'oldest' | 'relevance';
export type { StoryFormat };

/** The position after the last card of a page: its sort key, then its id (a total order). */
export interface CursorKey {
  /** `publishedAt` as SurrealDB writes it (latest/oldest), or the BM25 score (relevance). */
  key: string | number;
  /** The story's id, without the table. */
  id: string;
}

export interface BrowseQuery {
  /** Full-text search, trimmed; `null` = no search. */
  q: string | null;
  /**
   * Themes' ids, unique and sorted: only stories that carry every one. Empty = any. An
   * id that isn't a theme is ignored by the query (themes plan v3: a link to a deleted theme
   * shows every story).
   */
  themes: string[];
  format: StoryFormat | null;
  sort: Sort;
  limit: number;
  after: CursorKey | null;
  /**
   * Only these stories (ids, unique), on their own: the cards for hearts kept on a device
   * (M2). `null` = the normal list.
   */
  ids: string[] | null;
}

export const LIMIT = { default: 20, max: 50 } as const;
export const Q_MAX_CHARS = 200;
export const CURSOR_MAX_CHARS = 300;
/** At most this many ids in one `id` lookup. */
export const IDS_MAX = 50;

const SORTS: readonly Sort[] = ['latest', 'oldest', 'relevance'];
const KNOWN = new Set([
  'q',
  'theme',
  'format',
  'sort',
  'limit',
  'cursor',
  'id',
]);
const ID = /^[A-Za-z0-9_]{1,64}$/;
// SurrealDB's own datetime text: UTC, up to nanoseconds.
const DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;

const invalid = (errors: FieldError[]) =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    errors,
  );

const invalidCursor = () =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'invalid_cursor',
    'Invalid cursor',
    'Start again without a cursor: it is from another list, or it was changed.',
    [
      {
        pointer: '/cursor',
        code: 'invalid_cursor',
        message: 'Not a cursor for this list.',
      },
    ],
  );

/** For routes that take no query parameters: any is a `400`. */
export function refuseQueryParameters(query: Record<string, unknown>): void {
  const names = Object.keys(query);
  if (names.length > 0)
    throw invalid(
      names.map((n) => ({
        pointer: `/${pointerName(n)}`,
        code: 'unknown_parameter',
        message: 'This route takes no query parameters.',
      })),
    );
}

/**
 * The query string as Express parsed it (strings, or arrays of strings when repeated), read one
 * parameter at a time; each problem is kept, so the `400` lists them all.
 */
class QueryReader {
  readonly errors: FieldError[] = [];

  constructor(readonly query: Record<string, unknown>) {
    for (const name of Object.keys(query))
      if (!KNOWN.has(name))
        this.errors.push({
          pointer: `/${pointerName(name)}`,
          code: 'unknown_parameter',
          message: 'Unknown parameter.',
        });
  }

  fail(name: string, code: string, message: string): void {
    this.errors.push({ pointer: `/${name}`, code, message });
  }

  /** One value: a repeat or a nested object is an error. */
  single(name: string): string | undefined {
    const v = this.query[name];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') {
      this.fail(name, 'not_single', 'Give this parameter once.');
      return undefined;
    }
    return v;
  }
}

/** The search words, trimmed; null for none. */
function readSearch(r: QueryReader): string | null {
  const q = r.single('q')?.trim() || null;
  if (q !== null && [...q].length > Q_MAX_CHARS) {
    r.fail('q', 'too_long', `At most ${Q_MAX_CHARS} characters.`);
    return null;
  }
  return q;
}

/**
 * The theme and format: the filter every story list shares (libs/story-filters).
 * `theme` repeats, one value per theme.
 */
function readFilters(r: QueryReader) {
  const rawThemes = r.query['theme'];
  let themes: string[] = [];
  if (
    rawThemes !== undefined &&
    (typeof rawThemes === 'string' ||
      (Array.isArray(rawThemes) &&
        rawThemes.every((v) => typeof v === 'string')))
  )
    themes = typeof rawThemes === 'string' ? [rawThemes] : rawThemes;
  else if (rawThemes !== undefined)
    r.fail('theme', 'invalid', 'A theme id: letters, digits and underscores.');
  const { filters, errors } = checkStoryFilters({
    themes,
    format: r.single('format'),
  });
  r.errors.push(...errors);
  return filters;
}

/** The sort: by relevance with a search, newest first without one. */
function readSort(r: QueryReader, q: string | null): Sort {
  const sort = r.single('sort') ?? (q ? 'relevance' : 'latest');
  if (!SORTS.includes(sort as Sort))
    r.fail('sort', 'invalid', `One of ${SORTS.join(', ')}.`);
  else if (sort === 'relevance' && !q)
    r.fail('sort', 'needs_q', 'Sorting by relevance needs a search (q).');
  return sort as Sort;
}

function readLimit(r: QueryReader): number {
  const rawLimit = r.single('limit');
  if (rawLimit === undefined) return LIMIT.default;
  const limit = /^\d{1,3}$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!(limit >= 1 && limit <= LIMIT.max))
    r.fail('limit', 'out_of_range', `A whole number from 1 to ${LIMIT.max}.`);
  return limit;
}

/** Cards by id, for hearts kept on a device: on their own, never with filters or paging. */
function readIds(r: QueryReader): string[] | null {
  const rawIds = r.query['id'];
  if (rawIds === undefined) return null;
  const list = typeof rawIds === 'string' ? [rawIds] : rawIds;
  if (
    !Array.isArray(list) ||
    list.length < 1 ||
    list.length > IDS_MAX ||
    !list.every((id) => typeof id === 'string' && ID.test(id))
  )
    r.fail('id', 'invalid', `From 1 to ${IDS_MAX} story ids.`);
  else if (Object.keys(r.query).some((name) => name !== 'id'))
    r.fail(
      'id',
      'alone',
      'Give story ids on their own, without other parameters.',
    );
  else return [...new Set(list as string[])];
  return null;
}

/** Validates the query string Express parsed (strings, or arrays of strings when repeated). */
export function parseBrowseQuery(query: Record<string, unknown>): BrowseQuery {
  const r = new QueryReader(query);
  const q = readSearch(r);
  const filters = readFilters(r);
  const sort = readSort(r, q);
  const limit = readLimit(r);
  const cursor = r.single('cursor');
  if (cursor !== undefined && cursor.length > CURSOR_MAX_CHARS)
    r.fail('cursor', 'too_long', 'Not a cursor from this API.');
  const ids = readIds(r);

  if (r.errors.length > 0) throw invalid(r.errors);
  const parsed: BrowseQuery = {
    q,
    themes: filters.themes,
    format: filters.format,
    sort,
    limit,
    after: null,
    ids,
  };
  if (cursor !== undefined) parsed.after = decodeCursor(parsed, cursor);
  return parsed;
}

/**
 * An opaque cursor for the page after `last`, valid only with the same filters and sort.
 *
 * Not signed, on purpose. A cursor holds only a position in the list (a sort key and an id). The
 * filters come from the query string every time; the fingerprint only refuses a mix-up, and the
 * database applies them. Every field is validated strictly, so a changed cursor is a `400`, and a
 * forged but valid one can only start the same public, published list at another point.
 */
export function encodeCursor(query: BrowseQuery, last: CursorKey): string {
  return Buffer.from(
    JSON.stringify({ v: 1, f: fingerprint(query), k: [last.key, last.id] }),
  ).toString('base64url');
}

function decodeCursor(query: BrowseQuery, cursor: string): CursorKey {
  const [key, id] = cursorFields(query, cursor);
  // BM25 scores are small fractions. Above 2^53 every number is a whole one that surrealdb.js's
  // CBOR encoder refuses ("Number too big"), so a score is at most MAX_SAFE_INTEGER.
  const keyOk =
    query.sort === 'relevance'
      ? typeof key === 'number' && key >= 0 && key <= Number.MAX_SAFE_INTEGER
      : typeof key === 'string' && isDateTime(key);
  if (!keyOk || typeof id !== 'string' || !ID.test(id)) throw invalidCursor();
  const after = { key: key as string | number, id };
  // The position is bound as a query parameter. Anything the database driver can't send would be
  // a 500 there, so check it with the driver's own encoder here (defence in depth).
  try {
    CborCodec.DEFAULT.encode(after);
  } catch {
    throw invalidCursor();
  }
  return after;
}

/** The cursor's sort key and id, unchecked, once its envelope fits this list. */
function cursorFields(query: BrowseQuery, cursor: string): unknown[] {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalidCursor();
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  const c = decoded as { v?: unknown; f?: unknown; k?: unknown };
  if (
    !c ||
    c.v !== 1 ||
    c.f !== fingerprint(query) ||
    !Array.isArray(c.k) ||
    c.k.length !== 2 ||
    Object.keys(c).length !== 3
  )
    throw invalidCursor();
  return c.k as unknown[];
}

/**
 * A real UTC date and time from 1970 to 9999, at SurrealDB's precision. The database casts it, so
 * anything it would refuse (31 February, 24:00) must be a `400` here, never a `500` there.
 */
function isDateTime(text: string): boolean {
  const m = DATETIME.exec(text);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    year >= 1970 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}

/** What the cursor is bound to: the filters and the sort (not the page size). */
function fingerprint(query: BrowseQuery): string {
  return createHash('sha256')
    .update(JSON.stringify([query.q, query.themes, query.format, query.sort]))
    .digest('base64url')
    .slice(0, 16);
}

/** A parameter's name in a pointer, bounded and escaped (RFC 6901), never the value. */
function pointerName(name: string): string {
  return name.slice(0, 40).replace(/~/g, '~0').replace(/\//g, '~1');
}
