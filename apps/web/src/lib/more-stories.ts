import type { StoryPage } from './browse';
import { type BrowseFilters, browseHref } from './browse-query';
import { loadAnswered, type Unanswered } from './load-answered';

export type MoreStories =
  | { ok: true; page: StoryPage }
  /**
   * `noAnswer`: the request got no answer (offline, too slow); otherwise the site answered with
   * an error. `reference`: the one the load sent as its `traceparent`, so the message shows the
   * reference web's log line for it carries (REQ-ERR-010, SB29).
   */
  | Unanswered;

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
 * Browse's next page, from the browser, through {@link loadAnswered}: the reference is made
 * before the call and sent as its `traceparent`, and a call with no answer is cancelled after the
 * time allowed (Try again sends a new one) and reported once the page can reach us again
 * (REQ-ERR-013). Never throws: an error answer, or one that isn't a page, is a plain failure.
 */
export async function loadMoreStories(
  filters: BrowseFilters,
  cursor: string,
): Promise<MoreStories> {
  const result = await loadAnswered(moreStoriesHref(filters, cursor), (body) =>
    Array.isArray((body as StoryPage | null)?.data)
      ? (body as StoryPage)
      : undefined,
  );
  return result.ok ? { ok: true, page: result.value } : result;
}
