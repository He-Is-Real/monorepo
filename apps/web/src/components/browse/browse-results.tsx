'use client';

import { ErrorReference } from '@/components/errors/error-reference';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RestartingList } from '@/components/stories/card-player';
import {
  continueLayout,
  StoryMasonry,
} from '@/components/stories/story-masonry';
import { useNearEnd } from '@/components/stories/use-near-end';
import { Button, Text } from '@heisreal/web-ui';
import type { StorySummary } from '@/lib/browse';
import {
  type BrowseFilters,
  browseHref,
  favouritesOn,
  MAX_PAGES,
  parseBrowseSearch,
} from '@/lib/browse-query';
import { type CardLayout, type ColumnHeights, layoutFor } from '@/lib/masonry';
import { loadMoreStories } from '@/lib/more-stories';
import { problemText } from '@/lib/try-again-later';

interface Loaded {
  cards: StorySummary[];
  layouts: CardLayout[];
  heights: ColumnHeights;
  cursor: string | null;
  pages: number;
}

/**
 * Browse's cards in a balanced masonry, and loading more. The cards the server rendered
 * come with the layout for every column count; this island then measures the real cards and
 * loads further pages from web's own `/more-stories` (web's server calls the API). The next page
 * loads on its own whenever the reader nears the end, to the end of the list (Joel, 2026-10-31:
 * no page cap; `useNearEnd`). The number of pages is kept in the URL, so Back and reloads show
 * the same list.
 *
 * Every server render is the truth (stories are read fresh): `snapshot` is new each time
 * the server renders the page, and the list starts again from that render's cards, so a story
 * hidden, taken down to edit or deleted since the last render never stays on screen. It then reloads up to the
 * URL's page count, from the API.
 */
export function BrowseResults(props: ListProps & { snapshot: string }) {
  const { snapshot, ...list } = props;
  return (
    <RestartingList value={true}>
      <BrowseList key={snapshot} {...list} />
    </RestartingList>
  );
}

interface ListProps {
  filters: BrowseFilters;
  cards: StorySummary[];
  nextCursor: string | null;
  pagesLoaded: number;
  /** The cursor the list starts after (`?after=`), kept in the URL with the page count. */
  after: string | null;
}

function BrowseList({
  filters,
  cards,
  nextCursor,
  pagesLoaded,
  after,
}: ListProps) {
  const [loaded, setLoaded] = useState<Loaded>(() => {
    const layout = layoutFor(cards);
    return {
      cards,
      layouts: layout.cards,
      heights: layout.heights,
      cursor: nextCursor,
      pages: pagesLoaded,
    };
  });
  // 'noAnswer': the last load got no answer (offline, too slow), so the message says the site
  // couldn't be reached; 'error': any other failure, the generic message.
  const [status, setStatus] = useState<
    'idle' | 'loading' | 'error' | 'noAnswer'
  >('idle');
  // The failed load's reference: the one it sent, which web's log line for it carries (REQ-ERR-010).
  const [reference, setReference] = useState<string>();
  const [announcement, setAnnouncement] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const busy = useRef(false);
  const current = useRef(loaded);
  current.current = loaded;
  const focusFrom = useRef<number | null>(null);
  // False once this list is gone (a new render, other filters): a load still in flight then
  // changes nothing, not even the URL.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(
    async (byButton: boolean) => {
      const { cursor } = current.current;
      if (busy.current || !cursor) return false;
      busy.current = true;
      setStatus('loading');
      // Emptied while a page loads, so each page's "loaded" is a change screen readers announce.
      setAnnouncement('');
      // Never throws: a failure is `{ ok: false }`.
      const result = await loadMoreStories(filters, cursor);
      busy.current = false;
      if (!alive.current) return false;
      if (!result.ok) {
        setReference(result.reference);
        setStatus(result.noAnswer ? 'noAnswer' : 'error');
        return false;
      }
      const prev = current.current;
      const next = continueLayout(
        list.current,
        prev.layouts,
        prev.heights,
        result.page.data,
      );
      const pages = prev.pages + 1;
      focusFrom.current = byButton ? prev.cards.length : null;
      // The ref first, so a load straight after this one continues from here.
      current.current = {
        cards: [...prev.cards, ...result.page.data],
        layouts: [...prev.layouts, ...next.cards],
        heights: next.heights,
        cursor: result.page.nextCursor,
        pages,
      };
      setLoaded(current.current);
      setStatus('idle');
      // That more loaded, never how many (no story counts anywhere).
      setAnnouncement('More stories loaded.');
      // Keeps "Favourites only" if it was turned on meanwhile, or the address had it before the
      // browser knew who is signed in (Codex, #223).
      const favourites = favouritesOn(
        new URLSearchParams(window.location.search),
      );
      window.history.replaceState(
        null,
        '',
        browseHref(filters, { pages, after, favourites }),
      );
      return true;
    },
    [filters, after],
  );

  // Back can restore an older render of this page from Next's router cache (the first page
  // only) under a URL that says more pages were loaded: load the missing ones.
  useEffect(() => {
    const wanted = parseBrowseSearch({
      pages:
        new URLSearchParams(window.location.search).get('pages') ?? undefined,
    }).pages;
    let cancelled = false;
    void (async () => {
      while (
        !cancelled &&
        current.current.pages < wanted &&
        current.current.cursor &&
        (await load(false))
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  // Near the end: load the next page. An observer only acts for the list it was made for: once
  // a load has moved on (the ref), its sightings are of the shorter list still on screen, e.g.
  // Back's scroll restoring to the end of the first page while that page's second one is
  // arriving (#119).
  const pages = loaded.pages;
  const { sentinel, auto } = useNearEnd({
    active: !!loaded.cursor && status === 'idle',
    round: pages,
    onNear: () => {
      if (current.current.pages === pages) void load(false);
    },
  });

  // After Try again or "Show more stories", keyboard users carry on from the first new card.
  // Loads on their own never move focus.
  useEffect(() => {
    const from = focusFrom.current;
    if (from === null) return;
    focusFrom.current = null;
    list.current?.children[from]?.querySelector('a')?.focus();
  }, [loaded.cards]);

  return (
    <>
      <StoryMasonry
        cards={loaded.cards}
        layouts={loaded.layouts}
        listRef={list}
      />
      <div ref={sentinel} data-near-end="" aria-hidden="true" />
      <p role="status" data-more-loaded="" className="sr-only">
        {announcement}
      </p>
      <div className="mt-12 flex flex-col items-center gap-3 text-center">
        {status === 'loading' && (
          <Text size="small" tone="quiet">
            Loading more stories…
          </Text>
        )}
        {(status === 'error' || status === 'noAnswer') && (
          <>
            <Text role="alert" size="inherit" tone="quiet">
              {problemText(status === 'noAnswer')}
            </Text>
            <ErrorReference reference={reference} />
            <Button
              variant="outline"

              onClick={() => void load(true)}
            >
              Try again
            </Button>
          </>
        )}
        {status === 'idle' && loaded.cursor && !auto && (
          // Only where the browser can't tell when the end is near (no IntersectionObserver).
          <Button
            variant="outline"

            onClick={() => void load(true)}
          >
            Show more stories
          </Button>
        )}
        {loaded.cursor && (
          // Without JavaScript nothing loads on its own and the button can't work: a link makes
          // the server render one page more. Past the pages a link can rebuild (MAX_PAGES), it
          // starts after the last story shown instead, so the next page is always reached.
          <noscript>
            <Button asChild variant="outline">
              <a
                href={
                  loaded.pages < MAX_PAGES
                    ? browseHref(filters, { pages: loaded.pages + 1, after })
                    : browseHref(filters, { after: loaded.cursor })
                }
              >
                Show more stories
              </a>
            </Button>
          </noscript>
        )}
        {!loaded.cursor && (
          <Text size="inherit" tone="quiet">
            You’ve seen every story here.
          </Text>
        )}
      </div>
    </>
  );
}
