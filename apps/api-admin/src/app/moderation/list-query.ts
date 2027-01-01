import { BadRequestException } from '@nestjs/common';
import { isStoryId, recordKey } from '@heisreal/http';
import { checkStoryFilters } from '@heisreal/story-filters';
import { isCursorTime } from '../cursor-time';
import {
  type ListQuery,
  type ListRow,
  type Sort,
  SORTS,
} from './moderation.store';

/** A title search is 1–100 characters once trimmed. */
const MAX_SEARCH = 100;

export const invalid = (pointer: string, message: string) =>
  new BadRequestException({
    code: 'validation_failed',
    message,
    errors: [{ pointer, message }],
  });

export function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return 20;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) {
    throw invalid('/limit', 'limit is 1–50');
  }
  return n;
}

/**
 * The cursor: the sort it pages, and the last row's sort time as the database gave it
 * (to the nanosecond) and its own id, so no row repeats or is skipped. With the `rating` sort, its
 * rank and when the first page was read too.
 */
export function encodeCursor(sort: Sort, row: ListRow): string {
  const at = sort === 'changed' ? row.updatedAt : row.since;
  return Buffer.from(
    JSON.stringify([
      sort,
      at,
      recordKey(row.key),
      ...(sort === 'rating' ? [row.rank, row.asOf] : []),
    ]),
  ).toString('base64url');
}

const isTime = (v: unknown): v is string =>
  typeof v === 'string' && isCursorTime(v);

/** A cursor this service gave out for this sort, as ListQuery's `after`; anything else is a `400`. */
export function decodeCursor(
  raw: string | undefined,
  sort: Sort,
): ListQuery['after'] {
  if (raw === undefined) return undefined;
  try {
    const [given, at, entry, rank, asOf] = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as unknown[];
    if (
      given === sort &&
      isTime(at) &&
      typeof entry === 'string' &&
      isStoryId(entry)
    ) {
      if (sort !== 'rating') return [at, entry];
      if (typeof rank === 'number' && isTime(asOf)) {
        return [at, entry, rank, asOf];
      }
    }
  } catch {
    // fall through
  }
  throw invalid('/cursor', 'The cursor isn’t one this service gave out');
}

/** A query parameter's values: none, one, or repeated (Express's simple parser). */
function many(raw: unknown, pointer: string): string[] {
  if (raw === undefined) return [];
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw) && raw.every((v) => typeof v === 'string'))
    return raw as string[];
  throw invalid(pointer, 'Give it as one value, or repeat the parameter');
}

/**
 * The search, browse's theme and format filter (libs/story-filters) and the sort,
 * checked: anything else is a `400`.
 */
export function parseFilters(query: {
  q?: unknown;
  format?: unknown;
  theme?: unknown;
  sort?: unknown;
}) {
  const once = (raw: unknown, pointer: string) => {
    const values = many(raw, pointer);
    if (values.length > 1) throw invalid(pointer, 'Give this parameter once');
    return values[0];
  };
  const { filters, errors } = checkStoryFilters({
    // Themes stack: `theme` repeats, one value per theme.
    themes: many(query.theme, '/theme'),
    format: once(query.format, '/format'),
  });
  if (errors[0]) throw invalid(errors[0].pointer, errors[0].message);
  const sorts = many(query.sort, '/sort');
  const sort = (sorts[0] ?? 'oldest') as Sort;
  if (sorts.length > 1 || !SORTS.includes(sort)) {
    throw invalid('/sort', `sort is one of ${SORTS.join(', ')}`);
  }
  const qs = many(query.q, '/q');
  const q = qs[0]?.trim();
  if (
    qs.length > 1 ||
    (q !== undefined && (q === '' || [...q].length > MAX_SEARCH))
  ) {
    throw invalid('/q', `A title search is 1–${MAX_SEARCH} characters`);
  }
  return { ...filters, sort, q };
}
