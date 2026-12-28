import { sanitizeStoryFilters, toggleTheme } from '@heisreal/story-filters';
import type { BrowseParams, BrowseSort, StoryFormat } from './browse';

// The browse page's state lives in its URL (`/stories?q=&theme=&theme=&format=&sort=&pages=`; `theme`
// once per chosen theme; themes stack), so links,
// Back and reloads show the same stories ("the position is kept in the URL"). Anything the
// API would refuse is dropped here rather than turned into an error page.

export interface BrowseFilters {
  q: string;
  /** The chosen themes' ids, sorted: stories with every one (Joel 2026-11-21). */
  themes: string[];
  format: StoryFormat | null;
  sort: BrowseSort;
}

/** Cards per page. */
export const PAGE_SIZE = 15;
/**
 * "Favourites only" (`?favourites=1`; Joel, 2026-11-14): read in the browser alone
 * (browse-view.tsx). The server renders browse the same whatever it says.
 */
export const FAVOURITES_PARAM = 'favourites';

/** Whether this address (its search part) has "Favourites only" on. */
export const favouritesOn = (search: URLSearchParams | null): boolean =>
  search?.get(FAVOURITES_PARAM) === '1';
/**
 * How many pages a URL may ask the server to rebuild (`?pages=`). The list itself loads on past
 * it as the reader scrolls (no page cap since Joel, 2026-10-31); a reload shows the first 10.
 */
export const MAX_PAGES = 10;

/**
 * Where the list starts (`?after=`, the API's cursor): only the link without JavaScript makes
 * one, once a link one page longer would pass MAX_PAGES, so the next page is always
 * reached. `pages` then counts from it. The API's own cursor limit (browse.query.ts).
 */
const AFTER_MAX_CHARS = 300;

/** A search's most characters (Unicode code points), as api-public-read counts them. */
export const Q_MAX_CHARS = 200;
const SORTS: readonly BrowseSort[] = ['latest', 'oldest', 'relevance'];

/** The sort nobody chose: Best match with a search, Latest first without. */
export const defaultSort = (q: string): BrowseSort =>
  q ? 'relevance' : 'latest';

/** The chosen sort, or the default when none was or it needs a search and there is none. */
export const sortFor = (
  chosen: BrowseSort | undefined,
  q: string,
): BrowseSort =>
  chosen && (chosen !== 'relevance' || q) ? chosen : defaultSort(q);

type SearchParams = Record<string, string | string[] | undefined>;

const one = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;

/** Filters from untrusted input (the URL, or /more-stories' query). */
export function sanitizeFilters(input: {
  q?: unknown;
  /** `theme` once or repeated. */
  theme?: unknown;
  format?: unknown;
  sort?: unknown;
}): BrowseFilters {
  const q = [...(one(input.q)?.trim() ?? '')].slice(0, Q_MAX_CHARS).join('');
  const sort = one(input.sort) as BrowseSort | undefined;
  return {
    q,
    // The theme and format filter every story list shares (libs/story-filters).
    ...sanitizeStoryFilters({
      theme: input.theme,
      format: input.format,
    }),
    sort: sortFor(sort && SORTS.includes(sort) ? sort : undefined, q),
  };
}

export function parseBrowseSearch(sp: SearchParams): {
  filters: BrowseFilters;
  pages: number;
  /** The cursor the list starts after (`?after=`); null from the first story. */
  after: string | null;
} {
  const filters = sanitizeFilters({
    q: sp['q'],
    theme: sp['theme'],
    format: sp['format'],
    sort: sp['sort'],
  });
  const raw = one(sp['pages']);
  const n = raw && /^\d{1,3}$/.test(raw) ? Number(raw) : 1;
  const after = one(sp['after']);
  return {
    filters,
    pages: Math.min(MAX_PAGES, Math.max(1, n)),
    after: after && after.length <= AFTER_MAX_CHARS ? after : null,
  };
}

/**
 * The browse URL for these filters (defaults left out), optionally with a page count (after a
 * starting cursor) and with "Favourites only" kept on (Codex, #223: every browse link the browser builds keeps it).
 */
export function browseHref(
  filters: BrowseFilters,
  extra: { pages?: number; after?: string | null; favourites?: boolean } = {},
): string {
  const sp = new URLSearchParams();
  if (filters.q) sp.set('q', filters.q);
  for (const id of filters.themes) sp.append('theme', id);
  if (filters.format) sp.set('format', filters.format);
  if (filters.sort !== defaultSort(filters.q)) sp.set('sort', filters.sort);
  if (extra.after) sp.set('after', extra.after);
  if (extra.pages && extra.pages > 1) sp.set('pages', String(extra.pages));
  if (extra.favourites) sp.set(FAVOURITES_PARAM, '1');
  return sp.size ? `/stories?${sp}` : '/stories';
}

/** Each theme turns on and off on its own. */
export { toggleTheme };

/** The API call for these filters (`lib/browse.ts`). */
export function toBrowseParams(
  filters: BrowseFilters,
  cursor?: string,
): BrowseParams {
  return {
    q: filters.q || undefined,
    themes: filters.themes,
    format: filters.format ?? undefined,
    sort: filters.sort,
    limit: PAGE_SIZE,
    ...(cursor ? { cursor } : {}),
  };
}
