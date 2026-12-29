'use client';

import Link from 'next/link';
import { type MouseEvent, useContext, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  InFiltersPanel,
  useThemeChoices,
} from '@/components/browse/browse-filters';
import { ThemePicker } from '@/components/themes/theme-picker';
import { THEMES_MAX } from '@heisreal/story-filters';
import { Chip, ChipTick, Text } from '@heisreal/web-ui';
import { TextLink } from '@/components/page/text-link';
import type { ThemeCategory } from '@/lib/browse';
import { browseHref, favouritesOn, toggleTheme } from '@/lib/browse-query';

/**
 * Browse by theme (themes plan v3, mockup 3, Joel 2026-11-21): the shared picker, each
 * theme a link that turns it on or off (`?theme=` once per chosen theme); only stories with every
 * chosen theme show. With "Favourites only" on, it filters the favourites. A plain click is one of
 * BrowseChoices' navigations, so two themes pressed quickly both count (Codex, #259); a click
 * with a modifier key still just opens the link.
 */
export function ThemeFilter({
  categories,
  className,
}: {
  categories: ThemeCategory[];
  className?: string;
}) {
  // "Favourites only" stays on: its list is filtered by theme too.
  const favourites = favouritesOn(useSearchParams());
  const { view, chooseThemes } = useThemeChoices();
  const inPanel = useContext(InFiltersPanel);
  return (
    <ThemeLinks
      categories={categories}
      chosen={view.themes}
      hrefOf={(id) => browseHref(toggleTheme(view, id), { favourites })}
      onChoose={(id) => chooseThemes(toggleTheme(view, id).themes)}
      clearHref={browseHref({ ...view, themes: [] }, { favourites })}
      onClear={() => chooseThemes([])}
      headingLevel={inPanel ? 3 : 2}
      className={className}
    />
  );
}

/** The note shown when an 11th theme is tried (Joel 2026-11-21). */
export const THEME_LIMIT_NOTE = `You can choose up to ${THEMES_MAX} themes.`;

/**
 * Themes to filter a list by, as links in the shared picker: browse's, and the moderators'
 * list's, which filters exactly as browse does (Joel 2026-11-19; Joel
 * 2026-11-21). Each theme turns on and off on its own and shows ✓ when chosen; a "Clear themes"
 * link appears once any is chosen. `hrefOf` gives each theme's link (a chosen one's takes it
 * off), `clearHref` the list without themes. `onChoose` and `onClear`, if given, take a plain
 * click instead of the link (the moderators' list keeps choices made before the page catches
 * up); a click with a modifier key still opens the link.
 *
 * At most THEMES_MAX themes (Joel 2026-11-21: "yes display a theme limit note"): with that many
 * chosen, another stays unchosen and a short note says so, read out politely by screen readers;
 * it goes once a theme is taken off.
 */
export function ThemeLinks({
  categories,
  chosen,
  hrefOf,
  clearHref,
  onChoose,
  onClear,
  headingLevel = 2,
  className = 'mt-5',
}: {
  categories: ThemeCategory[];
  chosen: readonly string[];
  hrefOf: (themeId: string) => string;
  clearHref: string;
  onChoose?: (themeId: string) => void;
  onClear?: () => void;
  /** The category names' level: 3 under the Filters panel's own title. */
  headingLevel?: 2 | 3;
  /** Layout classes for the list (its margin). */
  className?: string;
}) {
  const full = chosen.length >= THEMES_MAX;
  const [triedMore, setTriedMore] = useState(false);
  // Below the limit again (a theme taken off, Clear themes, Back): the note goes.
  if (triedMore && !full) setTriedMore(false);
  if (categories.length === 0) return null;
  /** A plain click, handled here instead of following the link. */
  const plain = (handle: (() => void) | undefined) =>
    handle &&
    ((e: MouseEvent<HTMLAnchorElement>) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      e.preventDefault();
      handle();
    });
  return (
    <nav aria-label="Themes" className={className}>
      <ThemePicker
        headingLevel={headingLevel}
        categories={categories}
        chosen={chosen}
        renderTheme={(t) => {
          const on = chosen.includes(t.id);
          return (
            <Chip asChild chosen={on}>
              <Link
                href={hrefOf(t.id)}
                aria-current={on ? 'true' : undefined}
                scroll={false}
                onClick={plain(
                  !on && full
                    ? () => setTriedMore(true)
                    : onChoose && (() => onChoose(t.id)),
                )}
              >
                {on && <ChipTick />}
                {t.name}
              </Link>
            </Chip>
          );
        }}
      />
      {/* Always in the page and the accessibility tree (never display: none), so screen readers
          announce the note when its words appear; the spacing only comes with them. */}
      <Text role="status" size="small" tone="quiet" data-theme-limit="">
        {triedMore && full && (
          <span className="mt-2 block">{THEME_LIMIT_NOTE}</span>
        )}
      </Text>
      {chosen.length > 0 && (
        <TextLink
          href={clearHref}
          scroll={false}
          onClick={plain(onClear)}
          kind="standalone"
          className="mt-2"
          data-clear-themes=""
        >
          Clear themes
        </TextLink>
      )}
    </nav>
  );
}
