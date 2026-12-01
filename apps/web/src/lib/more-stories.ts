import { fetchAnswered, isNoAnswer } from './api-user';
import type { StoryPage } from './browse';
import { type BrowseFilters, browseHref } from './browse-query';

export type MoreStories =
  | { ok: true; page: StoryPage }
  /** `noAnswer`: the request got no answer (offline, too slow); otherwise the site answered with an error. */
  | { ok: false; noAnswer: boolean };

/** The address of browse's next page for these filters (app/more-stories/route.ts). */
export function moreStoriesHref(
  filters: BrowseFilters,
  cursor: string,
): string {
  const sp = new URLSearchParams(browseHref(filters).split('?')[1] ?? '');
  sp.set('cursor', cursor);
  return `/more-stories?${sp}`;
}

/**
 * Browse's next page, from the browser. Never throws: a request with no answer is `noAnswer`
 * (the same rule as every call to our APIs, `fetchAnswered`; it is cancelled after the time
 * allowed, so Try again sends a new one), and any other failure, an error answer or one that
 * can't be read, is a plain failure.
 */
export async function loadMoreStories(
  filters: BrowseFilters,
  cursor: string,
): Promise<MoreStories> {
  try {
    const res = await fetchAnswered(moreStoriesHref(filters, cursor), {
      cache: 'no-store',
    });
    if (!res.ok) return { ok: false, noAnswer: false };
    const page = (await res.json()) as StoryPage;
    if (!Array.isArray(page?.data)) return { ok: false, noAnswer: false };
    return { ok: true, page };
  } catch (err) {
    return { ok: false, noAnswer: isNoAnswer(err) };
  }
}
