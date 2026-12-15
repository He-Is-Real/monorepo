'use client';

/** /moderation's controls that choose what the list shows: the state tabs and the side panel. */

import Link from 'next/link';
import { type MouseEvent, useId, useState } from 'react';
import {
  type StoryFormat as Format,
  toggleTheme,
} from '@heisreal/story-filters';
import {
  cn,
  Heading,
  headingVariants,
  RadioGroup,
  SearchBox,
  Text,
  textVariants,
} from '@heisreal/web-ui';
import { ThemeLinks } from '@/components/browse/theme-filter';
import { TextLink } from '@/components/page/text-link';
import { FormatSelect } from '@/components/story-filters/format-select';
import type { ThemeCategory } from '@/lib/browse';
import { useLimitedField } from '@/lib/limited-field';
import {
  activeFilters,
  LIST_STATES,
  type ListCounts,
  type ListFilters,
  moderationHref,
  SORTS,
} from './moderation-api';

/** The states as tabs (links, so Back and a shared address work), each with its count. */
export function StateTabs({
  filters,
  states,
  counts,
  follow,
}: {
  filters: ListFilters;
  states: readonly (typeof LIST_STATES)[number][];
  counts: ListCounts | null;
  follow: (to: ListFilters, e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <nav aria-label="Story states" className="border-b border-border">
      {/* Phones scroll the tabs sideways, never the page. */}
      <ul
        className="relative -mb-px flex gap-1 overflow-x-auto"
        data-state-tabs=""
      >
        {states.map((s) => {
          const on = s.state === filters.state;
          const count = counts?.states[s.state];
          return (
            <li key={s.state} className="shrink-0">
              <Link
                href={moderationHref({ ...filters, state: s.state })}
                onClick={(e) => follow({ ...filters, state: s.state }, e)}
                aria-current={on ? 'page' : undefined}
                scroll={false}
                data-state-tab={s.state}
                className={cn(
                  'inline-flex min-h-11 items-center gap-2 border-b-[3px] px-3 py-2 whitespace-nowrap transition-colors sm:px-4',
                  on ? 'border-brand' : 'border-transparent',
                  textVariants({
                    size: 'inherit',
                    tone: on ? 'normal' : 'quiet',
                    weight: on ? 'bold' : 'normal',
                  }),
                )}
              >
                {s.label}
                {count !== undefined && (
                  <Text
                    as="span"
                    size="small"
                    tone="quiet"
                    weight="bold"
                    data-state-count=""
                    className="rounded-full bg-surface px-2"
                  >
                    <span className="sr-only">(</span>
                    {count}
                    <span className="sr-only">)</span>
                  </Text>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The grey capitals over each filter (the library's small heading). */
const SECTION_HEADING = cn('mb-2 block', headingVariants({ size: 'small' }));

/**
 * The search, sort, format and theme (the format and theme are browse's own controls and
 * filter, Joel 2026-11-19): beside the list from 1280 px; below that, folded into a
 * "Filters and sort" button. Each change goes to the address.
 */
export function SidePanel({
  filters,
  categories,
  counts,
  go,
  follow,
}: {
  filters: ListFilters;
  categories: ThemeCategory[];
  counts: ListCounts | null;
  go: (next: Partial<ListFilters>) => void;
  follow: (to: ListFilters, e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const n = activeFilters(filters);

  return (
    <div className="mb-6 xl:mb-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={() => setOpen(!open)}
        data-filters-toggle=""
        className={cn(
          'inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-input bg-input-background px-4 text-left xl:hidden',
          textVariants({ size: 'inherit', weight: 'bold' }),
        )}
      >
        Filters and sort ({n})
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className={`size-4 fill-none stroke-current transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
          strokeWidth="2"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <section
        id={`${id}-panel`}
        aria-label="Filters and sort"
        data-filters=""
        className={`${open ? 'block' : 'hidden'} mt-4 space-y-6 xl:mt-0 xl:block`}
      >
        <Search key={filters.q ?? ''} q={filters.q} go={go} />

        {/* The shared radio buttons: the Stories page's sort looks and works the same. */}
        <RadioGroup
          legend="Sort"
          options={SORTS.map((s) => ({ value: s.sort, label: s.label }))}
          value={filters.sort}
          onValueChange={(v) => go({ sort: v as ListFilters['sort'] })}
        />

        <div>
          <FormatSelect
            id={`${id}-format`}
            labelClassName={SECTION_HEADING}
            value={filters.format ?? ''}
            onValueChange={(v) => go({ format: (v || null) as Format | null })}
            counts={counts?.formats}
            wrapperClassName="w-full"
            className="w-full"
          />
        </div>

        {categories.length > 0 && (
          <div>
            <Heading level={2} size="small" className="mb-2 block">
              Themes
            </Heading>
            <ThemeLinks
              categories={categories}
              chosen={filters.themes}
              hrefOf={(t) => moderationHref(toggleTheme(filters, t))}
              onChoose={(t) => go(toggleTheme(filters, t))}
              clearHref={moderationHref({ ...filters, themes: [] })}
              onClear={() => go({ themes: [] })}
            />
          </div>
        )}

        {n > 0 && (
          <TextLink
            kind="standalone"
            href={moderationHref(cleared(filters))}
            onClick={(e) => follow(cleared(filters), e)}
            scroll={false}
          >
            Clear filters
          </TextLink>
        )}
      </section>
    </div>
  );
}

/** The same state and sort, with no search, format or theme. */
export const cleared = (f: ListFilters): ListFilters => ({
  ...f,
  q: null,
  format: null,
  themes: [],
});

/** A title search's limit, in characters as api-admin counts them (an emoji is one). */
const SEARCH_MAX = 100;

/** A title search: sent with Enter or the magnifier; an empty one clears it. */
function Search({
  q,
  go,
}: {
  q: string | null;
  go: (next: Partial<ListFilters>) => void;
}) {
  const id = useId();
  const [text, setText] = useState(q ?? '');
  const field = useLimitedField(text, SEARCH_MAX, setText);
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = text.trim();
        go({ q: trimmed === '' ? null : trimmed });
      }}
    >
      <label htmlFor={id} className="sr-only">
        Search titles
      </label>
      {/* The site's search box (the list keeps its layout, sharing the box). */}
      <SearchBox
        id={id}
        {...field}
        placeholder="Search titles…"
        autoComplete="off"
      />
    </form>
  );
}
